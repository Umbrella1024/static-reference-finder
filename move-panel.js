'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const BROADCAST = `${EXTENSION_NAME}:moves`;
const t = require('./localization').createTranslator(Editor);
const displayPath = (url) => String(url || '').replace(/^db:\/\//, '');

module.exports = Editor.Panel.define({
    template: '<div class="move-results"><h2 id="status" role="status" aria-live="polite"></h2><div id="summary"></div><pre id="details"></pre></div>',
    style: `
        :host { display: block; height: 100%; color: var(--color-normal-contrast, #ddd); background: var(--color-normal-fill, #242424); }
        .move-results { box-sizing: border-box; height: 100%; padding: 16px; overflow: auto; }
        h2 { font-size: 16px; line-height: 24px; margin: 0 0 12px; overflow-wrap: anywhere; }
        #summary { line-height: 24px; }
        pre { font: inherit; line-height: 22px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
    `,
    $: { status: '#status', summary: '#summary', details: '#details' },
    ready() {
        this._revision = 0;
        this._taskId = 0;
        this._closed = false;
        this._listener = (payload) => this.renderResults(payload);
        Editor.Message.addBroadcastListener(BROADCAST, this._listener);
        this.$.status.textContent = t('move_idle');
        Editor.Message.request(EXTENSION_NAME, 'getLatestMoveResults').then((payload) => {
            if (!this._closed) this.renderResults(payload);
        }).catch((error) => { if (!this._closed) this.$.status.textContent = error.message; });
    },
    beforeClose() {
        this._closed = true;
        Editor.Message.removeBroadcastListener(BROADCAST, this._listener);
    },
    methods: {
        renderResults(payload) {
            if (!payload || payload.taskId < this._taskId || (payload.taskId === this._taskId && payload.revision <= this._revision)) return;
            this._taskId = payload.taskId;
            this._revision = payload.revision;
            const results = payload.results || [];
            this.$.status.textContent = payload.error || (payload.running
                ? t(`move_${payload.phase}`, payload)
                : payload.canceled ? t('move_canceled') : payload.report ? payload.report.message : t('move_failed'));
            this.$.summary.textContent = t('move_summary', {
                success: results.filter((item) => item.ok).length, failed: results.filter((item) => !item.ok).length,
            });
            this.$.details.textContent = results.map((item) => item.ok
                ? t(item.unchanged ? 'move_unchanged_line' : 'move_success_line', { from: displayPath(item.from), to: displayPath(item.to) })
                : t('move_failure_line', { from: displayPath(item.from), error: item.error })).join('\n\n');
            if (payload.error && !results.length) this.$.details.textContent = payload.error;
        },
    },
});
