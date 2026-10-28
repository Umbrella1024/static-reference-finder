'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const flush = () => new Promise((resolve) => setImmediate(resolve));
function main(t, scanMissingReferences, ready = true) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'missing-integration-'));
    Fs.mkdirSync(Path.join(root, 'assets'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const entry = Path.join(__dirname, '../main.js');
    const nativeRequire = createRequire(entry);
    const module = { exports: {} };
    const opened = [];
    const broadcasts = [];
    const requests = [];
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, console, setImmediate, setTimeout, clearTimeout, Buffer,
        require: (name) => name === './missing-scanner' && scanMissingReferences ? { scanMissingReferences } : nativeRequire(name),
        Editor: {
            Project: { path: root }, I18n: { getLanguage: () => 'zh', t: (key) => key },
            Panel: { open: (name) => opened.push(name) },
            Message: {
                broadcast: (name, payload) => broadcasts.push({ name, payload }),
                async request(channel, method, ...args) {
                    requests.push({ channel, method, args });
                    if (method === 'query-ready') return ready;
                    if (method === 'query-asset-info') return null;
                    if (method === 'query-uuid') return 'owner-uuid';
                    if (method === 'query-url') return 'db://assets/sample.prefab';
                    if (method === 'open-asset' || method === 'open-scene') return;
                    throw new Error(`Unexpected request ${method}`);
                },
            },
        },
    });
    return { root, opened, broadcasts, requests, methods: module.exports.methods, unload: module.exports.unload };
}

test('menu starts an independent missing-reference scan and sends complete source/node context to its window', async (t) => {
    const manifest = require('../package.json');
    const menu = manifest.contributions.menu.find((item) => item.message === 'findMissingReferences');
    Assert.ok(menu);
    Assert.equal(manifest.panels.missing.main, 'missing-panel.js');
    Assert.deepEqual(manifest.contributions.messages.getLatestMissingResults.methods, ['getLatestMissingResults']);
    const p = main(t);
    Fs.writeFileSync(Path.join(p.root, 'assets/sample.prefab'), JSON.stringify([
        { __type__: 'cc.Node', _name: 'Root', _parent: null },
        { __type__: 'cc.Sprite', node: { __id__: 0 }, _spriteFrame: { __uuid__: 'missing-uuid' } },
    ]));
    const initial = await p.methods.findMissingReferences();
    Assert.equal(initial.scanning, true);
    let result;
    for (let index = 0; index < 100; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        result = await p.methods.getLatestMissingResults();
        if (!result.scanning) break;
    }
    Assert.equal(result.ok, true);
    Assert.equal(result.groups[0].issues[0].nodePath, 'Root');
    Assert.ok(p.opened.includes('static-reference-finder.missing'));
    Assert.ok(p.broadcasts.some((item) => item.name === 'static-reference-finder:missing' && item.payload.scanning));
    Assert.ok(p.requests.some((item) => item.method === 'query-asset-info' && item.args[0] === 'missing-uuid'));
    await p.methods.openResult(result.groups[0]);
    Assert.ok(p.requests.some((item) => item.method === 'open-asset' && item.args[0] === 'owner-uuid'));
    Assert.equal((await p.methods.getLatestMoveResults()), null);
});

test('an AssetDB that is still importing is reported as incomplete instead of declaring all references missing', async (t) => {
    let scans = 0;
    const p = main(t, async () => { scans += 1; return { groups: [], missingCount: 100 }; }, false);
    await p.methods.findMissingReferences();
    await flush();
    const result = await p.methods.getLatestMissingResults();
    Assert.equal(scans, 0);
    Assert.equal(result.ok, false);
    Assert.equal(result.scanning, false);
    Assert.match(result.error, /导入/);
});

test('scan entry returns before AssetDB work, supersedes pending scans, and invalidates work on unload', async (t) => {
    const jobs = [];
    const p = main(t, (root, options) => new Promise((resolve, reject) => jobs.push({ options, resolve, reject })));
    const first = await p.methods.findMissingReferences();
    await flush();
    Assert.equal(jobs.length, 1);
    const second = await p.methods.findMissingReferences();
    await flush();
    Assert.ok(second.scanId > first.scanId);
    Assert.equal(jobs[0].options.isCurrent(), false);
    jobs[1].resolve({ groups: [], scanned: 2, warnings: [], missingCount: 0 });
    await flush();
    jobs[0].options.onProgress({ groups: [], scanned: 999 });
    jobs[0].resolve({ groups: [], scanned: 999 });
    await flush();
    Assert.equal((await p.methods.getLatestMissingResults()).scanned, 2);
    const newest = p.broadcasts.findIndex((item) => item.payload.scanId === second.scanId);
    Assert.ok(p.broadcasts.slice(newest).every((item) => item.payload.scanId === second.scanId));
    await p.methods.findMissingReferences();
    await flush();
    jobs[2].reject(new Error('scanner failed'));
    await flush();
    Assert.equal((await p.methods.getLatestMissingResults()).error, 'scanner failed');
    await p.methods.findMissingReferences();
    await flush();
    p.unload();
    Assert.equal(jobs[3].options.isCurrent(), false);
    jobs[3].resolve(null);
    await flush();
});
