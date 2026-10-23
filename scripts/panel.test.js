'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

// Creator binds only definition.methods; copying the entire definition hides registration bugs.
function createPanel(request = async () => completed(1, ['assets/a.prefab']), language = 'zh') {
    const broadcasts = new Map();
    const calls = [];
    const definitionModule = { exports: {} };
    Vm.runInNewContext(Fs.readFileSync(Path.join(__dirname, '../panel.js'), 'utf8'), {
        module: definitionModule,
        require: createRequire(Path.join(__dirname, '../panel.js')),
        document: { createElement: () => new Element() },
        Editor: {
            I18n: { getLanguage: () => language, t: (key) => key },
            Panel: { define: (definition) => definition },
            Message: {
                request: async (channel, method, ...args) => {
                    calls.push({ channel, method, args });
                    return request(method, ...args);
                },
                addBroadcastListener: (name, listener) => broadcasts.set(name, listener),
                removeBroadcastListener: (name) => broadcasts.delete(name),
            },
        },
    });
    const definition = definitionModule.exports;
    const panel = { $: {} };
    Object.keys(definition.$).forEach((key) => { panel.$[key] = new Element(); });
    Object.keys(definition.methods).forEach((key) => {
        panel[key] = definition.methods[key].bind(panel);
    });
    return {
        panel, calls, broadcasts, template: definition.template, style: definition.style,
        ready: () => definition.ready.call(panel),
        close: () => definition.beforeClose.call(panel),
        broadcast: (payload) => broadcasts.get('static-reference-finder:results')(payload),
    };
}

class Element {
    constructor() {
        this.children = [];
        this.attributes = {};
        this.listeners = new Map();
        this._textContent = '';
    }
    get textContent() {
        return this._textContent + this.children.map((child) => child.textContent).join('');
    }
    set textContent(value) {
        this.innerHTML = '';
        this._textContent = String(value);
    }
    set innerHTML(value) {
        Assert.equal(value, '');
        this.children.forEach((child) => { child.parent = null; });
        this.children = [];
    }
    appendChild(child) {
        child.remove();
        child.parent = this;
        this.children.push(child);
    }
    remove() {
        if (this.parent) {
            const siblings = this.parent.children;
            siblings.splice(siblings.indexOf(this), 1);
            this.parent = null;
        }
    }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    querySelectorAll() { return this.children; }
    closest() { return this; }
    addEventListener(name, listener) { this.listeners.set(name, listener); }
    removeEventListener(name) { this.listeners.delete(name); }
}

function completed(scanId, paths) {
    return {
        ok: true, scanning: false, scanId, scanned: 20, durationMs: 5,
        target: { name: `target-${scanId}`, url: `db://assets/target-${scanId}.png` },
        results: paths.map((path) => ({ path, name: Path.basename(path), uuid: path, kind: '预制体' })),
    };
}

function completedWithNodePaths(scanId, path, nodePaths) {
    const payload = completed(scanId, [path]);
    payload.results[0].nodePaths = nodePaths;
    return payload;
}

function progress(scanId, paths = [], append = false) {
    return Object.assign(completed(scanId, paths), {
        ok: false, scanning: true, phase: 'scanning', found: paths.length, append,
    });
}

async function flush() {
    await new Promise((resolve) => setImmediate(resolve));
}

test('Creator-registered methods render results without top-level definition members', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    const { panel } = harness;
    panel.updateResults(completed(1, ['assets/a.prefab']));
    Assert.equal(panel.$.results.children.length, 1);
    Assert.match(panel.$.status.textContent, /找到 1 个引用/);
});

test('result rows display node paths when the scanner provides them', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    harness.panel.updateResults(completedWithNodePaths(1, 'assets/node.prefab', ['Canvas/Icon', 'Canvas/Badge']));
    Assert.match(harness.panel.$.results.textContent, /assets\/node\.prefab/);
    const details = harness.panel.$.results.children[0].children[2];
    Assert.equal(details.className, 'result-details');
    Assert.equal(details.children[0].className, 'result-path');
    Assert.equal(details.children[1].className, 'result-node-title');
    Assert.equal(details.children[1].textContent, '节点路径');
    Assert.equal(details.children[2].className, 'result-node-list');
    Assert.equal(details.children[2].children[0].className, 'result-node-entry');
    Assert.equal(details.children[2].children[0].children[0].textContent, '1.');
    Assert.deepEqual(
        Array.from(details.children[2].children[0].children[1].children, (level) => level.children[0].textContent),
        ['Canvas', 'Icon'],
    );
    Assert.equal(details.children[2].children[1].children[0].textContent, '2.');
    Assert.deepEqual(
        Array.from(details.children[2].children[1].children[1].children, (level) => level.children[0].textContent),
        ['Canvas', 'Badge'],
    );
    Assert.match(harness.style, /\.results[\s\S]*gap: 8px/);
});

test('native panel hierarchy keeps target and long paths inspectable', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    const payload = completedWithNodePaths(2, 'assets/very-long-prefab-path.prefab', ['Canvas/Panel/DeepNode']);
    harness.panel.updateResults(payload);

    const item = harness.panel.$.results.children[0];
    Assert.equal(item.getAttribute('aria-label'), '预制体 very-long-prefab-path.prefab');
    Assert.equal(harness.panel.$.target.title, 'target-2  (db://assets/target-2.png)');
    Assert.equal(item.children[2].children[0].title, 'assets/very-long-prefab-path.prefab');
    Assert.equal(
        item.children[2].children[2].children[0].children[1].children[0].children[0].title,
        'Canvas/Panel/DeepNode',
    );
    Assert.match(harness.style, /\.results[\s\S]*gap: 8px/);
    Assert.match(harness.style, /:focus-visible/);
    Assert.match(harness.style, /\.status[\s\S]*border/);
    Assert.match(harness.style, /\.result-node-level/);
    Assert.match(harness.style, /border-bottom/);
});

test('ready fetches results, clicking opens the displayed asset, and close removes listeners', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    const panel = harness.panel;
    Assert.equal(panel.$.results.children.length, 1);
    panel.$.results.listeners.get('click')({ target: panel.$.results.children[0] });
    await flush();
    Assert.equal(harness.calls[1].method, 'openResult');
    Assert.equal(harness.calls[1].args[0].path, 'assets/a.prefab');
    harness.close();
    Assert.equal(harness.broadcasts.size, 0);
    Assert.equal(panel.$.refresh.listeners.size, 0);
    Assert.equal(panel.$.results.listeners.size, 0);
});

test('request failures display the original error instead of throwing showError is not a function', async () => {
    const harness = createPanel(async () => { throw new Error('AssetDB unavailable'); });
    harness.ready();
    await flush();
    Assert.equal(harness.panel.$.empty.textContent, 'AssetDB unavailable');
    harness.close();
});

test('new scans replace old results and ignore all messages from earlier scans', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    const { panel } = harness;
    panel.updateResults(completed(1, ['assets/old.prefab']));
    panel.updateResults(progress(2));
    Assert.equal(panel.$.target.textContent, 'target-2  (db://assets/target-2.png)');
    Assert.equal(panel.$.results.children.length, 0);
    panel.updateResults(progress(1, ['assets/stale.prefab'], true));
    panel.updateResults(completed(1, ['assets/stale.prefab']));
    Assert.equal(panel.$.results.children.length, 0);
    panel.updateResults(progress(2, ['assets/new.prefab'], true));
    panel.updateResults(completed(2, ['assets/new.prefab']));
    Assert.equal(panel.$.results.children.length, 1);
    Assert.equal(panel._scanResults[0].path, 'assets/new.prefab');
});

test('an in-progress snapshot restores rows after reopening and repeated final delivery does not duplicate rows', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    const { panel } = harness;
    panel.updateResults(progress(3, ['assets/b.prefab']));
    Assert.equal(panel.$.results.children.length, 1);
    panel.updateResults(progress(3, ['assets/b.prefab', 'assets/a.prefab'], true));
    Assert.equal(panel.$.results.children.length, 2);
    const final = completed(3, ['assets/a.prefab', 'assets/b.prefab']);
    panel.updateResults(final);
    panel.updateResults(final);
    Assert.equal(panel.$.results.children.length, 2);
    Assert.equal(panel._scanResults[0].path, 'assets/a.prefab');
    Assert.equal(panel.$.results.children[0].getAttribute('data-result-index'), '0');
});

test('refresh and result-open failures use working instance methods', async () => {
    const harness = createPanel(async (method) => {
        if (method === 'openResult') { throw new Error('Cannot open asset'); }
        return completed(method === 'rescanLatest' ? 2 : 1, ['assets/a.prefab']);
    });
    harness.ready();
    await flush();
    harness.panel.$.refresh.listeners.get('click')();
    await flush();
    Assert.equal(harness.panel._scanId, 2);
    harness.panel.$.results.listeners.get('click')({ target: harness.panel.$.results.children[0] });
    await flush();
    Assert.equal(harness.panel.$.empty.textContent, 'Cannot open asset');
    harness.close();
});

test('waiting for a refresh response does not let an older scan replace the current target', async () => {
    const harness = createPanel(async (method) => {
        if (method === 'rescanLatest') { return new Promise(() => {}); }
        return completed(2, ['assets/current.prefab']);
    });
    harness.ready();
    await flush();
    harness.panel.$.refresh.listeners.get('click')();
    harness.broadcast(progress(1, ['assets/stale.prefab'], true));
    Assert.equal(harness.panel.$.target.textContent, 'target-2  (db://assets/target-2.png)');
    Assert.equal(harness.panel.$.results.children.length, 0);
    harness.close();
});

test('empty results clear previous rows and each panel owns its own state', async () => {
    const first = createPanel();
    const second = createPanel();
    first.ready();
    second.ready();
    await flush();
    first.broadcast(completed(2, []));
    Assert.equal(first.panel.$.results.children.length, 0);
    Assert.match(first.panel.$.empty.textContent, /没有找到引用/);
    Assert.equal(second.panel.$.results.children.length, 1);
    first.close();
    second.close();
});

test('completion shows resource coverage warnings even when results exist', async () => {
    const harness = createPanel();
    harness.ready();
    await flush();
    harness.broadcast(Object.assign(completed(2, ['assets/mat.mtl']), {
        warnings: ['导入依赖记录不可用，二进制和路径引用可能不完整。'],
    }));
    Assert.match(harness.panel.$.status.textContent, /二进制和路径引用可能不完整/);
    Assert.equal(harness.panel.$.results.children.length, 1);
    harness.close();
});

test('English editor displays English panel labels, scan progress and empty results', async () => {
    const harness = createPanel(async () => completed(1, []), 'en');
    harness.ready();
    await flush();
    Assert.match(harness.template, /Static Reference Finder/);
    Assert.match(harness.template, /Rescan/);
    Assert.match(harness.panel.$.status.textContent, /scanned 20 files, found 0 references/);
    Assert.equal(harness.panel.$.empty.textContent, 'No files reference this asset.');
    harness.broadcast(Object.assign(progress(2), { scanned: 100, total: 200 }));
    Assert.equal(harness.panel.$.status.textContent, 'Scanning 100 / 200 files, found 0 references (5 ms)');
    harness.close();
});
