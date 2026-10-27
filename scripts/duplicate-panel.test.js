'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

class Element {
    constructor() { this.children = []; this.attributes = {}; this.listeners = new Map(); this.text = ''; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
    set innerHTML(value) { Assert.equal(value, ''); this.text = ''; this.children = []; }
    appendChild(child) { this.children.push(child); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    closest() { return this; }
    addEventListener(key, fn) { this.listeners.set(key, fn); }
    removeEventListener(key) { this.listeners.delete(key); }
}

function result(scanId = 1) {
    return {
        scanId, ok: true, scanning: false, phase: 'completed', scanned: 7, duplicateFiles: 2,
        reclaimableBytes: 1024, skipped: 0, warnings: [],
        groups: [{ size: 1024, files: [
            { name: 'original.png', path: 'assets/a/original.png', file: 'a.png' },
            { name: 'copy.png', path: 'assets/b/copy.png', file: 'b.png' },
        ] }],
    };
}

function panel(request = async () => result(), language = 'zh') {
    const entry = Path.join(__dirname, '../duplicate-panel.js');
    const module = { exports: {} };
    const listeners = new Map();
    const calls = [];
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, require: createRequire(entry), document: { createElement: () => new Element() },
        Editor: {
            I18n: { getLanguage: () => language, t: (key) => key }, Panel: { define: (value) => value },
            Message: {
                async request(channel, method, ...args) { calls.push({ method, args }); return request(method, ...args); },
                addBroadcastListener: (name, fn) => listeners.set(name, fn),
                removeBroadcastListener: (name) => listeners.delete(name),
            },
        },
    });
    const definition = module.exports;
    const instance = { $: {} };
    Object.keys(definition.$).forEach((key) => { instance.$[key] = new Element(); });
    Object.keys(definition.methods).forEach((key) => { instance[key] = definition.methods[key].bind(instance); });
    definition.ready.call(instance);
    return { instance, calls, listeners, close: () => definition.beforeClose.call(instance) };
}
async function flush() { await new Promise((resolve) => setImmediate(resolve)); }

test('renders one group with every resource path, opens the clicked path, and cleans up listeners', async () => {
    const h = panel();
    await flush();
    Assert.equal(h.calls[0].method, 'getLatestDuplicateResults');
    Assert.equal(h.instance.$.results.children.length, 1);
    Assert.match(h.instance.$.results.textContent, /assets\/a\/original.png/);
    Assert.match(h.instance.$.results.textContent, /assets\/b\/copy.png/);
    Assert.match(h.instance.$.summary.textContent, /1.*2.*1 KiB/);
    const fileButton = h.instance.$.results.children[0].children[1];
    h.instance.$.results.listeners.get('click')({ target: fileButton });
    await flush();
    Assert.equal(h.calls[1].method, 'openResult');
    Assert.equal(h.calls[1].args[0].path, 'assets/a/original.png');
    h.close();
    Assert.equal(h.listeners.size, 0);
    Assert.equal(h.instance.$.refresh.listeners.size, 0);
});

test('progress and rescans replace old groups, ignore stale updates, and show incomplete coverage', async () => {
    const h = panel();
    await flush();
    h.instance.renderResults({ scanId: 2, scanning: true, phase: 'hashing', scanned: 20, hashed: 4, groups: [] });
    Assert.equal(h.instance.$.results.children.length, 0);
    Assert.match(h.instance.$.status.textContent, /4/);
    h.instance.renderResults(result(1));
    Assert.equal(h.instance.$.results.children.length, 0);
    h.instance.renderResults(Object.assign(result(2), { skipped: 1, warnings: ['assets/unreadable.png'] }));
    Assert.match(h.instance.$.status.textContent, /1/);
    h.instance.renderResults({ scanId: 2, scanning: true, phase: 'hashing', groups: [] });
    Assert.equal(h.instance.$.results.children.length, 1);
    h.instance.$.refresh.listeners.get('click')();
    await flush();
    Assert.equal(h.calls[h.calls.length - 1].method, 'findDuplicateResources');
    h.close();
});

test('English empty and error states are readable and unsafe-looking paths remain literal text', async () => {
    const h = panel(async () => Object.assign(result(), { groups: [], duplicateFiles: 0, reclaimableBytes: 0 }), 'en');
    await flush();
    Assert.match(h.instance.$.empty.textContent, /No duplicate/);
    const payload = result(2);
    payload.groups[0].files[0].path = 'assets/<img onerror=alert(1)>.png';
    h.instance.renderResults(payload);
    Assert.match(h.instance.$.results.textContent, /<img onerror=alert\(1\)>/);
    h.instance.renderResults({ scanId: 3, ok: false, scanning: false, groups: [], error: 'Permission denied' });
    Assert.match(h.instance.$.status.textContent, /Permission denied/);
    h.close();
});
