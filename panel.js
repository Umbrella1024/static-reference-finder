'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const RESULTS_BROADCAST = `${EXTENSION_NAME}:results`;
const t = require('./localization').createTranslator(typeof Editor === 'undefined' ? null : Editor);

const definition = {
  template: `
    <div class="static-reference-finder">
      <div class="header">
        <div>
          <div class="title">${t('title')}</div>
          <div id="target" class="target">${t('not_scanned')}</div>
        </div>
        <button id="refresh" class="refresh">${t('rescan')}</button>
      </div>
      <div id="status" class="status"></div>
      <div id="empty" class="empty"></div>
      <div id="results" class="results"></div>
    </div>
  `,

  style: `
    :host {
      display: block;
      height: 100%;
      color: var(--color-normal-contrast, #d7d7d7);
      background: var(--color-normal-fill, #242424);
      font-size: 12px;
    }
    .static-reference-finder {
      box-sizing: border-box;
      height: 100%;
      padding: 12px;
      overflow: auto;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--color-normal-border, #444);
    }
    .title {
      font-size: 14px;
      font-weight: 600;
    }
    .target {
      margin-top: 5px;
      max-width: 620px;
      overflow: hidden;
      color: var(--color-normal-contrast-weak, #aaa);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .refresh {
      flex: none;
      min-width: 74px;
      padding: 4px 10px;
      color: inherit;
      border: 1px solid var(--color-normal-border, #555);
      border-radius: 3px;
      background: var(--color-normal-fill-deep, #333);
      cursor: pointer;
    }
    .refresh:hover {
      background: var(--color-hover-fill, #3c3c3c);
    }
    .status {
      min-height: 18px;
      margin: 10px 0 4px;
      font-size: 18px;
      color: var(--color-normal-contrast-weak, #aaa);
    }
    .count-scanned {
      color: #67c23a;
    }
    .count-found {
      color: #f56c6c;
    }
    .empty {
      padding: 28px 10px;
      color: var(--color-normal-contrast-weak, #aaa);
      text-align: center;
    }
    .result-item {
      display: flex;
      align-items: flex-start;
      width: 100%;
      box-sizing: border-box;
      margin: 8px 0;
      padding: 8px 10px;
      color: inherit;
      border: 1px solid transparent;
      border-radius: 3px;
      background: var(--color-normal-fill-deep, #2c2c2c);
      cursor: pointer;
      text-align: left;
    }
    .result-item:hover {
      border-color: var(--color-focus-border, #5688c7);
      background: var(--color-hover-fill, #383838);
    }
    .result-kind {
      flex: none;
      width: 64px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--color-info-contrast, #82b1ff);
    }
    .result-name {
      overflow: hidden;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .result-details {
      display: flex;
      flex: 1;
      min-width: 0;
      flex-direction: column;
      margin-left: 12px;
    }
    .result-path {
      overflow: hidden;
      color: var(--color-normal-contrast-weak, #aaa);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .result-node-path {
      overflow: hidden;
      margin-top: 2px;
      color: var(--color-success-contrast, #67c23a);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .result-node-title {
      margin-top: 6px;
      color: var(--color-normal-contrast-weak, #aaa);
      font-size: 11px;
      font-weight: 600;
    }
  `,

  $: {
    target: '#target',
    status: '#status',
    empty: '#empty',
    results: '#results',
    refresh: '#refresh',
  },
  ready() {
    this._latestResults = null;
    this._scanResults = [];
    this._pathToItem = new Map();
    this._scanId = 0;
    const panel = this;
    this._broadcastListener = (payload) => {
      panel.updateResults(payload);
    };
    if (Editor.Message && typeof Editor.Message.addBroadcastListener === 'function') {
      Editor.Message.addBroadcastListener(RESULTS_BROADCAST, this._broadcastListener);
    }

    this._refreshHandler = () => {
      this.setLoading();
      requestExtension('rescanLatest')
        .then((payload) => {
          if (payload) {
            this.renderResults(payload);
          }
        })
        .catch((error) => this.showError(error));
    };
    this.$.refresh.addEventListener('click', this._refreshHandler);

    this._resultClickHandler = (event) => {
      const item = event.target && event.target.closest ? event.target.closest('[data-result-index]') : null;
      if (!item) {
        return;
      }
      const index = Number(item.getAttribute('data-result-index'));
      const result = this._scanResults[index];
      if (!result) {
        return;
      }
      requestExtension('openResult', result).catch((error) => this.showError(error));
    };
    this.$.results.addEventListener('click', this._resultClickHandler);

    requestExtension('getLatestResults')
      .then((payload) => this.renderResults(payload))
      .catch((error) => this.showError(error));
  },

  beforeClose() {
    if (this.$.refresh && this._refreshHandler) {
      this.$.refresh.removeEventListener('click', this._refreshHandler);
    }
    if (this.$.results && this._resultClickHandler) {
      this.$.results.removeEventListener('click', this._resultClickHandler);
    }
    if (
      this._broadcastListener &&
      Editor.Message &&
      typeof Editor.Message.removeBroadcastListener === 'function'
    ) {
      Editor.Message.removeBroadcastListener(RESULTS_BROADCAST, this._broadcastListener);
    }
    this._broadcastListener = null;
  },
  methods: {
    updateResults(payload) {
      this.renderResults(payload);
    },
    setResults(payload) {
      this.renderResults(payload);
    },
    'set-results'(payload) {
      this.renderResults(payload);
    },
    setLoading() {
      this._scanResults = [];
      this._pathToItem = new Map();
      this.$.status.textContent = t('loading');
      this.$.empty.textContent = '';
      this.$.results.innerHTML = '';
    },
    showError(error) {
      this.renderResults({
        ok: false,
        target: this._latestResults ? this._latestResults.target : null,
        results: [],
        scanned: 0,
        total: 0,
        found: 0,
        durationMs: 0,
        error: error && error.message ? error.message : String(error),
      });
    },

    renderResults(payload) {
      const results = payload || {};
      if (results.scanId && results.scanId < this._scanId) {
        return;
      }
      const newScan = results.scanId && results.scanId !== this._scanId;
      if (results.scanId) {
        this._scanId = results.scanId;
      }
      if (!results.append) {
        this._latestResults = results;
      }

      const target = results.target;
      if (target) {
        this.$.target.textContent = `${target.name || t('unnamed_asset')}${target.url ? `  (${target.url})` : ''}`;
      }
      if (!results.append || newScan) {
        this._scanResults = [];
        this._pathToItem = new Map();
        this.$.results.innerHTML = '';
      }
      if (!results.ok && !results.scanning) {
        this.$.status.textContent = '';
        this.$.empty.textContent = results.error || t('scan_failed');
        return;
      }

      const batch = Array.isArray(results.results) ? results.results : [];
      batch.forEach((result) => {
        if (this._pathToItem.has(result.path)) {
          return;
        }
        const item = this.createResultItem(result, this._scanResults.length);
        this._scanResults.push(result);
        this._pathToItem.set(result.path, item);
        this.$.results.appendChild(item);
      });
      if (results.scanning) {
        this.renderProgress(results);
        this.$.empty.textContent = '';
        return;
      }
      const count = this._scanResults.length;
      const warnings = Array.isArray(results.warnings) ? results.warnings.join(' ') : '';
      this.renderStatus('completed', { scanned: results.scanned || 0, found: count, duration: results.durationMs || 0 }, warnings ? `; ${warnings}` : '');
      this.$.empty.textContent = count === 0 ? t('no_results') : '';
    },

    renderProgress(payload) {
      if (payload.phase === 'collecting') {
        this.$.status.textContent = t('collecting', { count: payload.scanned || 0 });
        return;
      }
      this.renderStatus('scanning', {
        scanned: payload.scanned || 0,
        total: payload.total ? ` / ${payload.total}` : '',
        found: payload.found || 0,
        duration: payload.durationMs || 0,
      });
    },

    renderStatus(key, values, suffix = '') {
      const text = t(key, Object.assign({}, values, { scanned: '{scanned}', found: '{found}' }));
      this.$.status.textContent = '';
      text.split(/(\{scanned\}|\{found\})/).forEach((part) => {
        const span = document.createElement('span');
        if (part === '{scanned}' || part === '{found}') {
          const name = part.slice(1, -1);
          span.className = `count-${name}`;
          span.textContent = String(values[name]);
        } else {
          span.textContent = part;
        }
        this.$.status.appendChild(span);
      });
      if (suffix) {
        const span = document.createElement('span');
        span.textContent = suffix;
        this.$.status.appendChild(span);
      }
    },

    createResultItem(result, index) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'result-item';
      item.setAttribute('data-result-index', String(index));

      const kind = document.createElement('span');
      kind.className = 'result-kind';
      kind.textContent = result.kind || t('resource');
      kind.title = kind.textContent;
      item.appendChild(kind);

      const name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = result.name || t('unnamed');
      item.appendChild(name);

      const details = document.createElement('span');
      details.className = 'result-details';

      const filePath = document.createElement('span');
      filePath.className = 'result-path';
      filePath.textContent = result.path || result.url || '';
      details.appendChild(filePath);

      if (Array.isArray(result.nodePaths) && result.nodePaths.length > 0) {
        const nodeTitle = document.createElement('span');
        nodeTitle.className = 'result-node-title';
        nodeTitle.textContent = t('node_paths');
        details.appendChild(nodeTitle);

        result.nodePaths.forEach((path, pathIndex) => {
          const nodePath = document.createElement('span');
          nodePath.className = 'result-node-path';
          nodePath.textContent = `${pathIndex + 1}. ${path}`;
          nodePath.title = nodePath.textContent;
          details.appendChild(nodePath);
        });
      }
      item.appendChild(details);
      return item;
    },
  },
};

function requestExtension(methodName, ...args) {
  if (typeof Editor === 'undefined') {
    return Promise.reject(new Error(t('editor_api_unavailable')));
  }
  if (Editor.Message && typeof Editor.Message.request === 'function') {
    return Editor.Message.request(EXTENSION_NAME, methodName, ...args);
  }
  if (Editor.Ipc && typeof Editor.Ipc.sendToMain === 'function') {
    try {
      Editor.Ipc.sendToMain(`${EXTENSION_NAME}:${methodName}`, ...args);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return Promise.reject(new Error(t('message_api_unavailable')));
}

const panelApi = typeof Editor !== 'undefined' ? Editor.Panel : null;
module.exports = panelApi && typeof panelApi.define === 'function'
  ? panelApi.define(definition)
  : definition;
