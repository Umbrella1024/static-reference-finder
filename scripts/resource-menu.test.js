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
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, require: createRequire(entry), console,
        Editor: {
            I18n: { getLanguage: () => language, t: (key) => key },
            Selection: { getSelected: () => selected },
            Message: { async request(channel, method, payload) { calls.push({ channel, method, payload }); } },
            Dialog: { async error(message, options) { dialogs.push({ message, options }); } },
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

test('new move message is declared and delegates to the mover from the main process', async () => {
    const manifest = require('../package.json');
    Assert.deepEqual(manifest.contributions.messages.moveAssetsToFolder.methods, ['moveAssetsToFolder']);
    const entry = Path.join(__dirname, '../main.js');
    const nativeRequire = createRequire(entry);
    const module = { exports: {} };
    const calls = [];
    const editor = { I18n: { t: (key) => key, getLanguage: () => 'zh' } };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), {
        module, exports: module.exports, console, Editor: editor,
        require: (name) => name === './resource-mover' ? { async moveAssets(owner, assets) { calls.push({ owner, assets }); return { ok: true }; } } : nativeRequire(name),
    });
    const assets = [{ uuid: 'a' }];
    const result = await module.exports.methods.moveAssetsToFolder(assets);
    Assert.equal(result.ok, true);
    Assert.equal(calls[0].owner, editor);
    Assert.equal(calls[0].assets, assets);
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
    Assert.equal(result.canceled, true);
    Assert.equal(result.ok, true);
    Assert.equal(selected, 1);
});
