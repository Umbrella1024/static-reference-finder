'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

function main(t, scanDuplicates) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'duplicate-integration-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    Fs.mkdirSync(Path.join(root, 'assets'));
    const module = { exports: {} };
    const entry = Path.join(__dirname, '../main.js');
    const nativeRequire = createRequire(entry);
    const opened = [];
    const broadcasts = [];
    const messages = [];
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, Buffer, setImmediate, setTimeout, console,
        require: (name) => name === './duplicate-scanner' && scanDuplicates ? { scanDuplicates } : nativeRequire(name),
        Editor: {
            Project: { path: root },
            I18n: { getLanguage: () => 'zh', t: (key) => key },
            Panel: { open: (name) => opened.push(name) },
            Selection: { clear() {}, select() {} },
            Message: {
                broadcast: (name, payload) => broadcasts.push({ name, payload }),
                async request(channel, method, ...args) {
                    messages.push({ channel, method, args });
                    if (method === 'query-uuid') return 'resource-uuid';
                    if (method === 'query-asset-meta') return {};
                    if (method === 'query-url') return 'db://assets/a.bin';
                    if (method === 'open-asset') return;
                    throw new Error(`Unexpected request: ${method}`);
                },
            },
        },
    });
    return { root, opened, broadcasts, messages, methods: module.exports.methods, unload: module.exports.unload };
}

test('duplicate menu message opens its own window and reports all paths without disturbing reference state', async (t) => {
    const manifest = require('../package.json');
    const menu = manifest.contributions.menu.find((item) => item.message === 'findDuplicateResources');
    Assert.ok(menu);
    Assert.equal(menu.label, 'i18n:static-reference-finder.find_duplicates');
    Assert.deepEqual(manifest.contributions.messages[menu.message].methods, ['findDuplicateResources']);
    Assert.equal(manifest.panels.duplicates.main, 'duplicate-panel.js');
    const p = main(t);
    Fs.writeFileSync(Path.join(p.root, 'assets/a.bin'), 'same');
    Fs.mkdirSync(Path.join(p.root, 'assets/nested'));
    Fs.writeFileSync(Path.join(p.root, 'assets/nested/b.bin'), 'same');
    const references = await p.methods.findReferences({ uuid: 'reference-target', file: Path.join(p.root, 'assets/a.bin') });
    const result = await p.methods[menu.message]();
    Assert.equal(result.ok, true);
    Assert.deepEqual(Array.from(result.groups[0].files, (file) => file.path), ['assets/a.bin', 'assets/nested/b.bin']);
    Assert.ok(p.opened.includes('static-reference-finder.duplicates'));
    Assert.ok(p.broadcasts.some((item) => item.name === 'static-reference-finder:duplicates' && item.payload.scanning));
    Assert.equal((await p.methods.getLatestResults()).scanId, references.scanId);
    Assert.equal((await p.methods.getLatestDuplicateResults()).scanId, result.scanId);
    await p.methods.openResult(result.groups[0].files[0]);
    Assert.ok(p.messages.some((item) => item.method === 'open-asset' && item.args[0] === 'resource-uuid'));
});

test('restarting and unloading duplicate scans invalidate old work and preserve the latest snapshot', async (t) => {
    const jobs = [];
    const p = main(t, (root, options) => new Promise((resolve) => jobs.push({ options, resolve })));
    const first = p.methods.findDuplicateResources();
    Assert.equal(jobs.length, 1);
    const second = p.methods.findDuplicateResources();
    Assert.equal(jobs[0].options.isCurrent(), false);
    jobs[1].resolve({ groups: [], scanned: 2, warnings: [] });
    const latest = await second;
    jobs[0].options.onProgress({ groups: [], scanned: 999 });
    jobs[0].resolve({ groups: [], scanned: 999, warnings: [] });
    await first;
    Assert.equal((await p.methods.getLatestDuplicateResults()).scanned, 2);
    Assert.equal(latest.scanId, 2);
    const afterSecondStarted = p.broadcasts.findIndex((item) => item.payload.scanId === 2);
    Assert.ok(p.broadcasts.slice(afterSecondStarted).every((item) => item.payload.scanId === 2));
    const third = p.methods.findDuplicateResources();
    p.unload();
    Assert.equal(jobs[2].options.isCurrent(), false);
    jobs[2].resolve(null);
    await third;
});
