'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const BROADCAST = `${EXTENSION_NAME}:duplicates`;
const t = require('./localization').createTranslator(typeof Editor === 'undefined' ? null : Editor);

function formatBytes(bytes) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = bytes || 0;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return `${Number(value.toFixed(2))} ${units[index]}`;
}

function request(method, ...args) {
    if (Editor.Message && typeof Editor.Message.request === 'function') {
        return Editor.Message.request(EXTENSION_NAME, method, ...args);
    }
    if (Editor.Ipc && typeof Editor.Ipc.sendToMain === 'function') {
        Editor.Ipc.sendToMain(`${EXTENSION_NAME}:${method}`, ...args);
        return Promise.resolve();
    }
    return Promise.reject(new Error(t('message_api_unavailable')));
}

const definition = {
    template: `
        <div class="duplicate-finder">
            <div class="toolbar">
                <div><h2>${t('duplicate_title')}</h2><div class="scope">${t('duplicate_scope')}</div></div>
                <button id="refresh" type="button">${t('rescan')}</button>
            </div>
            <div id="status" class="status" role="status" aria-live="polite"></div>
            <div id="summary" class="summary"></div>
            <div id="empty" class="empty"></div>
            <div id="results" class="results"></div>
        </div>
    `,
    style: `
        :host { display: block; height: 100%; color: var(--color-normal-contrast, #ddd); background: var(--color-normal-fill, #242424); font-size: 12px; }
        .duplicate-finder { box-sizing: border-box; height: 100%; padding: 14px; overflow: auto; }
        .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--color-normal-border, #444); }
        h2 { font-size: 15px; margin: 0 0 6px; }
        .scope, .status { color: var(--color-normal-contrast-weak, #aaa); line-height: 20px; }
        .status { padding: 10px 0 4px; }
        .summary { line-height: 20px; padding-bottom: 10px; color: var(--color-info-contrast, #82b1ff); }
        button { color: inherit; font: inherit; cursor: pointer; border: 1px solid var(--color-normal-border, #555); border-radius: 3px; background: var(--color-normal-fill-deep, #303030); }
        #refresh { flex: none; padding: 6px 12px; }
        button:hover { background: var(--color-hover-fill, #3c3c3c); border-color: var(--color-focus-border, #5688c7); }
        button:focus-visible { outline: 1px solid var(--color-focus-border, #5688c7); outline-offset: 1px; }
        .results { display: flex; flex-direction: column; gap: 12px; }
        .group { padding: 10px; border: 1px solid var(--color-normal-border, #444); border-radius: 4px; background: var(--color-normal-fill-deep, #2c2c2c); }
        .group-title { margin: 0 0 8px; font-size: 12px; line-height: 20px; overflow-wrap: anywhere; }
        .file-path { display: block; box-sizing: border-box; width: 100%; padding: 7px 9px; margin-top: 5px; text-align: left; line-height: 18px; overflow-wrap: anywhere; word-break: break-word; }
        .empty { text-align: center; color: var(--color-normal-contrast-weak, #aaa); line-height: 24px; }
    `,
    $: { status: '#status', summary: '#summary', empty: '#empty', results: '#results', refresh: '#refresh' },
    ready() {
        this._scanId = 0;
        this._finishedScanId = 0;
        this._requestId = 0;
        this._renderedGroupCount = -1;
        this._files = [];
        this._listener = (payload) => this.renderResults(payload);
        if (Editor.Message && typeof Editor.Message.addBroadcastListener === 'function') {
            Editor.Message.addBroadcastListener(BROADCAST, this._listener);
        }
        this._refresh = () => this.requestResults('findDuplicateResources');
        this._click = (event) => {
            const button = event.target && event.target.closest ? event.target.closest('[data-file-index]') : null;
            const file = button && this._files[Number(button.getAttribute('data-file-index'))];
            if (file) request('openResult', file).catch((error) => { this.$.status.textContent = error.message; });
        };
        this.$.refresh.addEventListener('click', this._refresh);
        this.$.results.addEventListener('click', this._click);
        this.requestResults('getLatestDuplicateResults');
    },
    beforeClose() {
        this._requestId += 1;
        this.$.refresh.removeEventListener('click', this._refresh);
        this.$.results.removeEventListener('click', this._click);
        if (Editor.Message && typeof Editor.Message.removeBroadcastListener === 'function') {
            Editor.Message.removeBroadcastListener(BROADCAST, this._listener);
        }
    },
    methods: {
        'set-results'(payload) { this.renderResults(payload); },
        updateResults(payload) { this.renderResults(payload); },
        async requestResults(method) {
            const requestId = ++this._requestId;
            try {
                const payload = await request(method);
                if (requestId === this._requestId && payload) this.renderResults(payload);
            } catch (error) {
                if (requestId === this._requestId) this.$.status.textContent = error.message;
            }
        },
        renderResults(payload) {
            if (!payload || payload.scanId < this._scanId) return;
            if (payload.scanning && payload.scanId === this._finishedScanId) return;
            const newScan = payload.scanId !== this._scanId;
            this._scanId = payload.scanId;
            const groups = Array.isArray(payload.groups) ? payload.groups : [];
            if (!payload.scanning) this._finishedScanId = payload.scanId;
            const phases = {
                collecting: 'duplicate_collecting', hashing: 'duplicate_hashing',
                comparing: 'duplicate_comparing', completed: 'duplicate_completed',
            };
            this.$.status.textContent = payload.error || t(phases[payload.phase] || 'duplicate_collecting', {
                scanned: payload.scanned || 0, hashed: payload.hashed || 0, processed: payload.processed || 0,
                groups: groups.length, duration: payload.durationMs || 0,
            });
            if (payload.skipped) this.$.status.textContent += ` ${t('duplicate_skipped', { count: payload.skipped })}`;
            this.$.status.title = (payload.warnings || []).join('\n');
            this.$.summary.textContent = t('duplicate_summary', {
                groups: groups.length, files: payload.duplicateFiles || 0, size: formatBytes(payload.reclaimableBytes),
            });
            this.$.empty.textContent = !payload.scanning && payload.ok && !groups.length ? t('duplicate_empty') : '';
            if (newScan || !payload.scanning || groups.length !== this._renderedGroupCount) {
                this._files = [];
                this.$.results.innerHTML = '';
                groups.forEach((group, index) => {
                    const section = document.createElement('section');
                    section.className = 'group';
                    const title = document.createElement('h3');
                    title.className = 'group-title';
                    title.textContent = t('duplicate_group', {
                        index: index + 1, name: group.files[0].name,
                        count: group.files.length, size: formatBytes(group.size),
                    });
                    section.appendChild(title);
                    group.files.forEach((file) => {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'file-path';
                        button.textContent = file.path;
                        button.title = file.path;
                        button.setAttribute('data-file-index', String(this._files.length));
                        this._files.push(file);
                        section.appendChild(button);
                    });
                    this.$.results.appendChild(section);
                });
                this._renderedGroupCount = groups.length;
            }
        },
    },
};

module.exports = Editor.Panel && typeof Editor.Panel.define === 'function' ? Editor.Panel.define(definition) : definition;
