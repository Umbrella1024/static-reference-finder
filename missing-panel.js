'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const BROADCAST = `${EXTENSION_NAME}:missing`;
const t = require('./localization').createTranslator(Editor);
const request = (method, ...args) => Editor.Message.request(EXTENSION_NAME, method, ...args);

module.exports = Editor.Panel.define({
    template: `
        <div class="missing-finder">
            <div class="toolbar"><h2>${t('missing_title')}</h2><button id="refresh">${t('rescan')}</button></div>
            <div class="scope">${t('missing_scope')}</div>
            <div id="status" role="status" aria-live="polite"></div>
            <div id="summary"></div><pre id="warnings"></pre><div id="empty"></div><div id="results"></div>
        </div>`,
    style: `
        :host { display: block; height: 100%; font-size: 12px; color: var(--color-normal-contrast, #ddd); background: var(--color-normal-fill, #242424); }
        .missing-finder { box-sizing: border-box; padding: 14px; height: 100%; overflow: auto; }
        .toolbar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
        h2 { font-size: 16px; margin: 0; }
        .scope { color: var(--color-normal-contrast-weak, #aaa); line-height: 20px; }
        #status { margin-top: 12px; line-height: 22px; white-space: pre-wrap; overflow-wrap: anywhere; }
        #summary { line-height: 26px; color: var(--color-info-contrast, #82b1ff); }
        #warnings { color: var(--color-warn-contrast, #ffc66d); max-height: 150px; overflow: auto; }
        pre { font: inherit; line-height: 20px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
        #empty { padding: 12px 0; }
        section { border: 1px solid var(--color-normal-border, #444); border-radius: 4px; margin: 10px 0; padding: 10px; }
        button { font: inherit; color: inherit; background: var(--color-normal-fill-deep, #303030); border: 1px solid var(--color-normal-border, #555); padding: 6px 10px; cursor: pointer; border-radius: 3px; }
        button:hover { border-color: var(--color-focus-border, #5688c7); }
        button:focus-visible { outline: 1px solid var(--color-focus-border, #5688c7); }
        .file { display: block; width: 100%; text-align: left; overflow-wrap: anywhere; }
        .issue { border-top: 1px solid var(--color-normal-border, #444); margin-top: 10px; padding-top: 10px; }
    `,
    $: { refresh: '#refresh', status: '#status', summary: '#summary', warnings: '#warnings', empty: '#empty', results: '#results' },
    ready() {
        this._closed = false;
        this._scanId = 0;
        this._revision = -1;
        this._requestId = 0;
        this._groups = [];
        this._rendered = new Map();
        this._listener = (payload) => this.renderResults(payload);
        this._refresh = () => this.requestResults('findMissingReferences');
        this._click = (event) => {
            const button = event.target && event.target.closest ? event.target.closest('[data-file-index]') : null;
            const group = button && this._groups[Number(button.getAttribute('data-file-index'))];
            if (group) request('openResult', group).catch((error) => { if (!this._closed) this.$.status.textContent = error.message; });
        };
        Editor.Message.addBroadcastListener(BROADCAST, this._listener);
        this.$.refresh.addEventListener('click', this._refresh);
        this.$.results.addEventListener('click', this._click);
        this.requestResults('getLatestMissingResults');
    },
    beforeClose() {
        this._closed = true;
        this._requestId += 1;
        Editor.Message.removeBroadcastListener(BROADCAST, this._listener);
        this.$.refresh.removeEventListener('click', this._refresh);
        this.$.results.removeEventListener('click', this._click);
    },
    methods: {
        async requestResults(method) {
            const requestId = ++this._requestId;
            try {
                const payload = await request(method);
                if (!this._closed && requestId === this._requestId) this.renderResults(payload);
            } catch (error) {
                if (!this._closed && requestId === this._requestId) this.$.status.textContent = error.message;
            }
        },
        renderResults(payload) {
            if (this._closed || !payload || payload.scanId < this._scanId
                || (payload.scanId === this._scanId && payload.revision <= this._revision)) return;
            const newScan = payload.scanId !== this._scanId;
            this._scanId = payload.scanId;
            this._revision = payload.revision;
            const groups = payload.groups || [];
            this.$.status.textContent = payload.error || t(payload.scanning ? 'missing_progress' : 'missing_completed', {
                scanned: payload.scanned || 0, checked: payload.checked || 0, current: payload.current || '', duration: payload.durationMs || 0,
            });
            this.$.summary.textContent = t('missing_summary', { files: groups.length, count: payload.missingCount || 0 });
            this.$.warnings.textContent = (payload.skipped ? `${t('missing_incomplete', { count: payload.skipped })}\n` : '') + (payload.warnings || []).join('\n');
            this.$.empty.textContent = !payload.scanning && payload.ok && payload.complete && !groups.length ? t('missing_empty') : '';
            if (newScan || groups.length < this._groups.length) {
                this.$.results.innerHTML = '';
                this._rendered.clear();
            }
            this._groups = groups;
            groups.forEach((group, index) => {
                let rendered = this._rendered.get(group.path);
                if (!rendered) {
                    const section = document.createElement('section');
                    const file = document.createElement('button');
                    file.className = 'file';
                    file.textContent = group.path;
                    file.setAttribute('data-file-index', String(index));
                    section.appendChild(file);
                    this.$.results.appendChild(section);
                    rendered = { section, count: 0 };
                    this._rendered.set(group.path, rendered);
                }
                // 同轮结果只增加，Meta 在同一文件下补充问题时只添加新增的条目。
                group.issues.slice(rendered.count).forEach((issue) => {
                    const detail = document.createElement('pre');
                    detail.className = 'issue';
                    const location = issue.nodePath ? t('missing_node', { path: issue.nodePath })
                        : t(group.nodeResource ? 'missing_unlocated' : 'missing_file_level');
                    detail.textContent = `${location}\n${t('missing_issue', {
                        uuid: issue.uuid, component: issue.component || t('unnamed'), field: issue.field || '__uuid__',
                    })}`;
                    if (issue.source && issue.source !== group.path) detail.textContent += `\n${t('missing_source', { path: issue.source })}`;
                    rendered.section.appendChild(detail);
                });
                rendered.count = group.issues.length;
            });
        },
    },
});
