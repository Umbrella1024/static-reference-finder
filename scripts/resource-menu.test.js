'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

function menu(selected = [], language = 'zh') {
    const entry = Path.join(__dirname, '../assets-menu.js');
    const module = { exports: {} };
    const calls = [];
    const dialogs = [];
    const show = async (message, options) => { dialogs.push({ message, options }); };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, require: createRequire(entry), console,
        Editor: {
            I18n: { getLanguage: () => language, t: (key) => key },
            Selection: { getSelected: () => selected },
            Message: { async request(channel, method, payload) { calls.push({ channel, method, payload }); } },
            Dialog: { info: show, warn: show, error: show },
        },
    });
    return { get: module.exports.onAssetMenu, calls, dialogs };
}

test('all plugin context actions carry a localized plugin-name prefix', () => {
    const h = menu();
    const items = h.get({ uuid: 'a', file: 'a.png' });
    Assert.deepEqual(Array.from(items, (item) => item.label), [
        '静态引用查找器 → 查找引用', '静态引用查找器 → 移动文件到目标文件夹',
    ]);
    const english = menu([], 'en').get({ uuid: 'a' });
    Assert.ok(english.every((item) => item.label.startsWith('Static Reference Finder → ')));
});

test('moving a selected context asset captures the whole current multi-selection', async () => {
    const h = menu(['a', 'b']);
    await h.get({ uuid: 'a' })[1].click();
    Assert.equal(h.calls[0].method, 'moveAssetsToFolder');
    Assert.deepEqual(Array.from(h.calls[0].payload, (item) => item.uuid), ['a', 'b']);
});

test('multi-selection is captured before native menu clicks can change selection', async () => {
    const selected = ['a', 'b', 'c'];
    const h = menu(selected);
    const items = h.get({ uuid: 'a' });
    selected.splice(1);
    await items[1].click();
    Assert.deepEqual(Array.from(h.calls[0].payload, (item) => item.uuid), ['a', 'b', 'c']);
});

test('the menu accepts the task without waiting for or opening a native result dialog', async () => {
    const entry = Path.join(__dirname, '../assets-menu.js');
    const module = { exports: {} };
    const dialogs = [];
    const report = { type: 'info', message: '移动成功', options: { title: '静态引用查找器', detail: 'assets/destination/a.png', buttons: ['确定'], default: 0, cancel: 0 } };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, require: createRequire(entry), console,
        Editor: {
            I18n: { t: (key) => key, getLanguage: () => 'zh' },
            Message: { async request() { return { ok: true, report }; } },
            Dialog: { async info(message, options) { dialogs.push({ message, options }); } },
        },
    });
    await module.exports.onAssetMenu({ uuid: 'a' })[1].click();
    Assert.equal(dialogs.length, 0);
});

test('right-clicking an unselected file moves that file instead of a stale selection', async () => {
    const h = menu(['a', 'b']);
    await h.get({ uuid: 'other' })[1].click();
    Assert.deepEqual(Array.from(h.calls[0].payload, (item) => item.uuid), ['other']);
});

test('explicit multi-asset context payloads work and folder menus are excluded', async () => {
    const h = menu();
    await h.get([{ uuid: 'a' }, { uuid: 'b' }])[1].click();
    Assert.deepEqual(Array.from(h.calls[0].payload, (item) => item.uuid), ['a', 'b']);
    Assert.equal(h.get({ uuid: 'directory', isDirectory: true }).length, 0);
});

test('main accepts immediately, reopens a running task, publishes progress, and permits the next task after completion', async () => {
    const manifest = require('../package.json');
    Assert.deepEqual(manifest.contributions.messages.moveAssetsToFolder.methods, ['moveAssetsToFolder']);
    const entry = Path.join(__dirname, '../main.js');
    const nativeRequire = createRequire(entry);
    const module = { exports: {} };
    const calls = [];
    const opened = [];
    const updates = [];
    let finish;
    const editor = {
        I18n: { t: (key) => key, getLanguage: () => 'zh' },
        Selection: { getSelected: () => ['a', 'b'] },
        Panel: { open: (name) => opened.push(name) },
        Message: { broadcast: (name, payload) => updates.push({ name, payload }) },
    };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, console, Editor: editor,
        require: (name) => name === './resource-mover' ? { moveAssets(owner, assets, options) { calls.push({ owner, assets, options }); return new Promise((resolve) => { finish = resolve; }); } } : nativeRequire(name),
    });
    const assets = [{ uuid: 'a' }];
    const result = await module.exports.methods.moveAssetsToFolder(assets);
    Assert.equal(result.accepted, true);
    Assert.equal(result.count, 2);
    Assert.equal(calls[0].owner, editor);
    Assert.deepEqual(Array.from(calls[0].assets, (asset) => asset.uuid), ['a', 'b']);
    Assert.equal(calls[0].options.showResult, false);
    Assert.equal((await module.exports.methods.moveAssetsToFolder(assets)).busy, true);
    Assert.equal(calls.length, 1);
    Assert.equal(opened.length, 2);
    Assert.ok(opened.every((name) => name === 'static-reference-finder.moves'));
    calls[0].options.onProgress({ phase: 'moving', index: 2, total: 2, current: 'assets/b.png', results: [{ ok: true }] });
    Assert.equal((await module.exports.methods.getLatestMoveResults()).index, 2);
    finish({ ok: true, results: [{ ok: true }, { ok: true }], report: { message: '移动成功' } });
    await new Promise((resolve) => setImmediate(resolve));
    const latest = await module.exports.methods.getLatestMoveResults();
    Assert.equal(latest.running, false);
    Assert.equal(latest.results.length, 2);
    Assert.equal(latest.report.message, '移动成功');
    Assert.ok(updates.length >= 3);
    Assert.equal((await module.exports.methods.moveAssetsToFolder(assets)).accepted, true);
    finish({ canceled: true, results: [] });
});

test('reloading the main entry does not retain a previously cached UUID-based mover', async (t) => {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'resource-move-reload-'));
    Fs.mkdirSync(Path.join(root, 'assets'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const entry = Path.join(__dirname, '../main.js');
    const nativeRequire = createRequire(entry);
    const moverPath = nativeRequire.resolve('./resource-mover');
    const previous = nativeRequire.cache[moverPath];
    t.after(() => {
        if (previous) nativeRequire.cache[moverPath] = previous;
        else delete nativeRequire.cache[moverPath];
    });
    // 模拟旧移动模块仍留在主进程的真实 Node require.cache 中。
    nativeRequire.cache[moverPath] = {
        id: moverPath, filename: moverPath, loaded: true,
        exports: { async moveAssets() { return { ok: false, error: 'cached mover still passes UUID as URL' }; } },
    };
    let selected = 0;
    const editor = {
        Project: { path: root },
        I18n: { t: (key) => key, getLanguage: () => 'zh' },
        Dialog: { async select() { selected += 1; return { canceled: true, filePaths: [] }; } },
    };
    const module = { exports: {} };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, console, Editor: editor, require: nativeRequire,
    });
    const result = await module.exports.methods.moveAssetsToFolder([{ uuid: 'a' }]);
    Assert.equal(result.accepted, true);
    // realpath 是真实文件 I/O；并发运行其他测试时，两个事件循环回合不保证已完成。
    const deadline = Date.now() + 1000;
    while (!(await module.exports.methods.getLatestMoveResults()).canceled && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    Assert.equal((await module.exports.methods.getLatestMoveResults()).canceled, true);
    Assert.equal(selected, 1);
});
