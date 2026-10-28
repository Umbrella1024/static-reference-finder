'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

test('move window shows counts, per-file progress, successful paths and failures, and ignores stale replies', async () => {
    const entry = Path.join(__dirname, '../move-panel.js');
    const module = { exports: {} };
    const listeners = new Map();
    let reply;
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, require: createRequire(entry),
        Editor: {
            I18n: { getLanguage: () => 'zh', t: (key) => key }, Panel: { define: (value) => value },
            Message: {
                request(channel, method) { Assert.equal(method, 'getLatestMoveResults'); return new Promise((resolve) => { reply = resolve; }); },
                addBroadcastListener: (name, fn) => listeners.set(name, fn),
                removeBroadcastListener: (name) => listeners.delete(name),
            },
        },
    });
    const definition = module.exports;
    const instance = { $: { status: {}, summary: {}, details: {} } };
    instance.renderResults = definition.methods.renderResults.bind(instance);
    definition.ready.call(instance);
    const update = listeners.get('static-reference-finder:moves');
    update({ taskId: 1, revision: 1, running: true, phase: 'choosing', total: 3 });
    Assert.match(instance.$.status.textContent, /3/);
    update({ taskId: 1, revision: 3, running: true, phase: 'moving', index: 2, total: 3, current: 'assets/b.png' });
    Assert.match(instance.$.status.textContent, /2\/3.*assets\/b.png/);
    reply({ taskId: 1, revision: 2, running: true, phase: 'querying', index: 1, total: 3 });
    await new Promise((resolve) => setImmediate(resolve));
    Assert.match(instance.$.status.textContent, /2\/3/);
    update({ taskId: 1, revision: 4, running: false, report: { message: '部分移动失败' }, results: [
        { ok: true, from: 'db://assets/a.png', to: 'db://assets/destination/a.png' },
        { ok: false, from: 'db://assets/b.png', error: 'Permission denied' },
    ] });
    Assert.match(instance.$.details.textContent, /assets\/destination\/a.png/);
    Assert.match(instance.$.details.textContent, /Permission denied/);
    Assert.match(instance.$.summary.textContent, /1.*1/);
    update({ taskId: 2, revision: 1, running: true, phase: 'choosing', total: 2 });
    Assert.match(instance.$.status.textContent, /2/);
    update({ taskId: 1, revision: 5, running: false, error: 'old task' });
    Assert.doesNotMatch(instance.$.status.textContent, /old task/);
    update({ taskId: 2, revision: 2, running: false, canceled: true });
    Assert.match(instance.$.status.textContent, /取消/);
    definition.beforeClose.call(instance);
    Assert.equal(listeners.size, 0);
});

test('move panel and its snapshot message are declared in the manifest', () => {
    const manifest = require('../package.json');
    Assert.equal(manifest.panels.moves.main, 'move-panel.js');
    Assert.equal(manifest.panels.moves.type, 'simple');
    Assert.deepEqual(manifest.contributions.messages.getLatestMoveResults.methods, ['getLatestMoveResults']);
});
