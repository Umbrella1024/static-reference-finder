'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

class Element {
    constructor() { this.children = []; this.listeners = new Map(); this.attributes = {}; this.text = ''; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
    set innerHTML(value) { Assert.equal(value, ''); this.text = ''; this.children = []; }
    appendChild(child) { this.children.push(child); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    closest() { return this; }
    addEventListener(key, value) { this.listeners.set(key, value); }
    removeEventListener(key) { this.listeners.delete(key); }
}
function result(scanId = 1, revision = 2) {
    return { scanId, revision, ok: true, scanning: false, scanned: 3, checked: 2, missingCount: 2, warnings: [], groups: [{
        file: 'sample.prefab', path: 'assets/sample.prefab', name: 'sample.prefab', nodeResource: true,
        issues: [
            { uuid: 'gone-a', nodePath: 'Root/Icon', component: 'cc.Sprite', field: '_spriteFrame', source: 'assets/sample.prefab' },
            { uuid: 'gone-b', nodePath: '', component: 'cc.Unknown', field: 'texture', source: 'assets/sample.prefab.meta' },
        ],
    }] };
}
function panel(request = async () => result(), language = 'zh') {
    const entry = Path.join(__dirname, '../missing-panel.js');
    const module = { exports: {} };
    const listeners = new Map();
    const calls = [];
    const created = [];
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, require: createRequire(entry), document: { createElement: () => { const element = new Element(); created.push(element); return element; } },
        Editor: {
            I18n: { getLanguage: () => language, t: (key) => key }, Panel: { define: (value) => value },
            Message: {
                async request(channel, method, ...args) { calls.push({ method, args }); return request(method, ...args); },
                addBroadcastListener: (name, fn) => listeners.set(name, fn), removeBroadcastListener: (name) => listeners.delete(name),
            },
        },
    });
    const definition = module.exports;
    const instance = { $: {} };
    Object.keys(definition.$).forEach((key) => { instance.$[key] = new Element(); });
    Object.keys(definition.methods).forEach((key) => { instance[key] = definition.methods[key].bind(instance); });
    definition.ready.call(instance);
    return { instance, calls, listeners, created, close: () => definition.beforeClose.call(instance) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('window renders grouped file paths, node paths, fields and Meta sources, and opens files through the existing entry', async () => {
    const h = panel();
    await flush();
    Assert.equal(h.calls[0].method, 'getLatestMissingResults');
    Assert.match(h.instance.$.results.textContent, /Root\/Icon/);
    Assert.match(h.instance.$.results.textContent, /无法定位节点/);
    Assert.match(h.instance.$.results.textContent, /_spriteFrame/);
    Assert.match(h.instance.$.results.textContent, /gone-b/);
    Assert.match(h.instance.$.results.textContent, /sample.prefab.meta/);
    const button = h.instance.$.results.children[0].children[0];
    h.instance.$.results.listeners.get('click')({ target: button });
    await flush();
    Assert.equal(h.calls[1].method, 'openResult');
    h.instance.$.refresh.listeners.get('click')();
    await flush();
    Assert.equal(h.calls[h.calls.length - 1].method, 'findMissingReferences');
    h.close();
    Assert.equal(h.listeners.size, 0);
    Assert.equal(h.instance.$.results.listeners.size, 0);
});

test('progress appends new file groups and Meta issues without rebuilding previously rendered results', () => {
    const h = panel(() => new Promise(() => {}));
    const groups = [];
    for (let index = 0; index < 100; index += 1) {
        const group = result().groups[0];
        group.path = `assets/${index}.prefab`;
        group.issues = [group.issues[0]];
        groups.push(group);
        h.instance.renderResults({ scanId: 1, revision: index + 1, scanning: true, groups: groups.slice(), missingCount: groups.length });
    }
    Assert.equal(h.created.length, 300);
    Assert.equal(h.instance.$.results.children.length, 100);
    groups[0] = Object.assign({}, groups[0], { issues: groups[0].issues.concat(result().groups[0].issues[1]) });
    h.instance.renderResults({ scanId: 1, revision: 101, scanning: true, groups, missingCount: 101 });
    Assert.equal(h.created.length, 301);
    Assert.match(h.instance.$.results.children[0].textContent, /gone-b/);
    h.close();
});

test('progress, empty and incomplete coverage are distinct, stale payloads and closed-panel replies are ignored', async () => {
    let reply;
    const h = panel(() => new Promise((resolve) => { reply = resolve; }));
    h.instance.renderResults(result(2, 3));
    reply(result(1, 9));
    await flush();
    Assert.match(h.instance.$.results.textContent, /gone-a/);
    h.instance.renderResults({ scanId: 2, revision: 2, scanning: true, groups: [] });
    Assert.match(h.instance.$.results.textContent, /gone-a/);
    h.instance.renderResults({ scanId: 3, revision: 1, scanning: true, scanned: 20, checked: 10, groups: [] });
    Assert.match(h.instance.$.status.textContent, /20/);
    Assert.equal(h.instance.$.empty.textContent, '');
    h.instance.renderResults({ scanId: 3, revision: 2, scanning: false, ok: true, complete: false, skipped: 1, warnings: ['query timed out'], groups: [] });
    Assert.match(h.instance.$.warnings.textContent, /query timed out/);
    Assert.doesNotMatch(h.instance.$.empty.textContent, /没有发现/);
    h.instance.renderResults({ scanId: 4, revision: 1, scanning: false, ok: true, complete: true, groups: [] });
    Assert.match(h.instance.$.empty.textContent, /没有发现/);
    h.close();
    h.instance.renderResults(result(5, 1));
    Assert.equal(h.instance.$.results.children.length, 0);
});

test('English labels and literal unsafe-looking paths render without HTML and transport errors stay visible', async () => {
    const payload = result();
    payload.groups[0].path = 'assets/<img onerror=alert(1)>.prefab';
    const h = panel(async () => payload, 'en');
    await flush();
    Assert.match(h.instance.$.results.textContent, /<img onerror=alert\(1\)>/);
    Assert.match(h.instance.$.results.textContent, /Unable to locate node/);
    h.instance.renderResults({ scanId: 2, revision: 1, scanning: false, error: 'Permission denied', groups: [] });
    Assert.match(h.instance.$.status.textContent, /Permission denied/);
    h.close();
});
