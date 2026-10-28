'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

function fixture(t) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'resource-mover-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const assets = Path.join(root, 'assets');
    const destination = Path.join(assets, 'destination');
    Fs.mkdirSync(destination, { recursive: true });
    const records = new Map();
    const dialogs = [];
    const moves = [];
    const rejected = new Set();
    const editor = {
        Project: { path: root },
        I18n: { getLanguage: () => 'zh', t: (key) => key },
        Dialog: {
            async select() { return editor.choice; },
            async info(message, options) { dialogs.push({ type: 'info', message, options }); },
            async warn(message, options) { dialogs.push({ type: 'warn', message, options }); },
            async error(message, options) { dialogs.push({ type: 'error', message, options }); },
        },
        choice: { canceled: false, filePaths: [destination] },
        Message: {
            async request(channel, method, ...args) {
                Assert.equal(channel, 'asset-db');
                if (method === 'query-asset-info') {
                    if (records.has(args[0])) return records.get(args[0]);
                    if (args[0] === 'db://assets/destination') return { uuid: 'folder', isDirectory: true, readonly: false };
                    return Array.from(records.values()).find((info) => info.url === args[0] || info.file === args[0]) || null;
                }
                if (method === 'move-asset') {
                    const [sourceUrl, url, options] = args;
                    Assert.match(sourceUrl, /^db:\/\//, 'move-asset requires a source URL, not a UUID');
                    const source = Array.from(records.values()).find((info) => info.url === sourceUrl);
                    Assert.ok(source, 'The source URL must identify the existing asset');
                    const uuid = source.uuid;
                    moves.push({ sourceUrl, uuid, url, options });
                    Assert.equal(options.overwrite, false);
                    Assert.equal(options.rename, false);
                    if (rejected.has(uuid)) throw new Error('AssetDB rejected this file');
                    const file = Path.join(assets, url.slice('db://assets/'.length));
                    Assert.equal(Fs.existsSync(file), false, 'Never overwrite an existing file');
                    Fs.renameSync(source.file, file);
                    const moved = Object.assign({}, source, { file, url });
                    records.set(uuid, moved);
                    // Creator 的移动消息可能正常完成但不返回 AssetInfo。
                    return undefined;
                }
                throw new Error(`Unexpected request: ${method}`);
            },
        },
    };
    const entry = Path.join(__dirname, '../resource-mover.js');
    const module = { exports: {} };
    Vm.runInNewContext(Fs.readFileSync(entry, 'utf8'), { module, exports: module.exports, require: createRequire(entry), setTimeout, clearTimeout });
    function write(name, data = name) {
        const file = Path.join(assets, name);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        Fs.writeFileSync(file, data);
        return file;
    }
    function asset(uuid, name, extra = {}) {
        const info = Object.assign({ uuid, file: write(name), url: `db://assets/${name}`, isDirectory: false, readonly: false }, extra);
        records.set(uuid, info);
        return { uuid };
    }
    return { root, assets, destination, editor, records, dialogs, moves, rejected, write, asset, move: (inputs, options) => module.exports.moveAssets(editor, inputs, Object.assign({ verificationTimeoutMs: 100 }, options)) };
}

test('moves multiple files through AssetDB with _1 naming, preserving UUIDs and showing actual latest paths', async (t) => {
    const p = fixture(t);
    p.write('destination/icon.png', 'existing');
    p.write('destination/icon_1.png', 'existing numbered');
    const first = p.asset('first', 'a/icon.png');
    const second = p.asset('second', 'b/icon.png');
    const result = await p.move([first, second, first]);
    Assert.equal(result.ok, true);
    Assert.equal(result.results.length, 2);
    Assert.deepEqual(p.moves.map((move) => [move.uuid, move.url]), [
        ['first', 'db://assets/destination/icon_2.png'], ['second', 'db://assets/destination/icon_3.png'],
    ]);
    Assert.equal(p.records.get('first').uuid, 'first');
    Assert.equal(Fs.readFileSync(Path.join(p.destination, 'icon.png'), 'utf8'), 'existing');
    Assert.equal(p.dialogs.length, 1);
    Assert.equal(p.dialogs[0].type, 'info');
    Assert.match(p.dialogs[0].options.detail, /assets\/destination\/icon_2\.png/);
    Assert.match(p.dialogs[0].options.detail, /assets\/destination\/icon_3\.png/);
});

test('passes the authoritative asset URL to move-asset while keeping UUID-based queries', async (t) => {
    const p = fixture(t);
    const result = await p.move([p.asset('asset-uuid', 'source/image.png')]);
    Assert.equal(result.ok, true);
    Assert.equal(p.moves.length, 1);
    Assert.equal(p.moves[0].sourceUrl, 'db://assets/source/image.png');
    Assert.equal(p.records.get('asset-uuid').url, 'db://assets/destination/image.png');
    Assert.equal(result.results[0].uuid, 'asset-uuid');
});

test('continues a batch after failure and reports both successful paths and failure reasons', async (t) => {
    const p = fixture(t);
    const inputs = [p.asset('a', 'a.png'), p.asset('b', 'b.png'), p.asset('c', 'c.png')];
    p.rejected.add('b');
    const result = await p.move(inputs);
    Assert.equal(result.ok, false);
    Assert.deepEqual(Array.from(result.results, (item) => item.ok), [true, false, true]);
    Assert.equal(p.dialogs[0].type, 'warn');
    Assert.match(p.dialogs[0].options.detail, /assets\/destination\/a.png/);
    Assert.match(p.dialogs[0].options.detail, /AssetDB rejected this file/);
    Assert.equal(Fs.existsSync(Path.join(p.assets, 'b.png')), true);
});

test('cancelled directory selection performs no moves and opens no result dialog', async (t) => {
    const p = fixture(t);
    p.editor.choice = { canceled: true, filePaths: [] };
    const result = await p.move([p.asset('a', 'a.png')]);
    Assert.equal(result.canceled, true);
    Assert.equal(p.moves.length, 0);
    Assert.equal(p.dialogs.length, 0);
});

test('rejects destination outside assets, including a directory link to outside', async (t) => {
    const p = fixture(t);
    const outside = Path.join(p.root, 'outside');
    Fs.mkdirSync(outside);
    Fs.symlinkSync(outside, Path.join(p.assets, 'escape'), 'junction');
    p.editor.choice = { canceled: false, filePaths: [Path.join(p.assets, 'escape')] };
    const result = await p.move([p.asset('a', 'a.png')]);
    Assert.equal(result.ok, false);
    Assert.equal(p.moves.length, 0);
    Assert.equal(p.dialogs[0].type, 'error');
    Assert.match(p.dialogs[0].options.detail, /assets/);
});

test('rejects readonly and virtual resources without preventing valid files from moving', async (t) => {
    const p = fixture(t);
    const result = await p.move([
        p.asset('readonly', 'readonly.png', { readonly: true }),
        p.asset('base@sub', 'sub.png'), p.asset('valid', 'valid.png'),
    ]);
    Assert.deepEqual(Array.from(result.results, (item) => item.ok), [false, false, true]);
    Assert.deepEqual(p.moves.map((move) => move.uuid), ['valid']);
});

test('a file already in the target folder keeps its name and needs no AssetDB move', async (t) => {
    const p = fixture(t);
    const result = await p.move([p.asset('a', 'destination/a.png')]);
    Assert.equal(result.ok, true);
    Assert.equal(p.moves.length, 0);
    Assert.equal(result.results[0].to, 'db://assets/destination/a.png');
});

test('uses occupied directories and orphaned Meta names when allocating a free filename', async (t) => {
    const p = fixture(t);
    Fs.mkdirSync(Path.join(p.destination, 'icon.png'));
    p.write('destination/icon_1.png.meta', 'fixture orphan marker');
    await p.move([p.asset('a', 'icon.png')]);
    Assert.equal(p.moves[0].url, 'db://assets/destination/icon_2.png');
});

test('an empty move response is still failure if the UUID remains at its original path', async (t) => {
    const p = fixture(t);
    const originalRequest = p.editor.Message.request;
    p.editor.Message.request = async (channel, method, ...args) => method === 'move-asset' ? null : originalRequest(channel, method, ...args);
    const result = await p.move([p.asset('a', 'a.png')]);
    Assert.equal(result.ok, false);
    Assert.equal(p.dialogs[0].type, 'error');
});

test('confirms successful moves by UUID even when the move service returns undefined', async (t) => {
    const p = fixture(t);
    const result = await p.move([p.asset('original-uuid', 'source/icon.png')]);
    Assert.equal(result.ok, true);
    Assert.equal(result.results[0].uuid, 'original-uuid');
    Assert.equal(result.results[0].to, 'db://assets/destination/icon.png');
    Assert.equal(Fs.existsSync(Path.join(p.assets, 'source/icon.png')), false);
    Assert.equal(Fs.existsSync(Path.join(p.destination, 'icon.png')), true);
    Assert.equal(p.dialogs[0].type, 'info');
});

test('returns a complete result report without opening a main-process dialog when requested by the panel', async (t) => {
    const p = fixture(t);
    const result = await p.move([p.asset('a', 'source/a.png'), p.asset('b', 'source/b.png')], { showResult: false });
    Assert.equal(result.ok, true);
    Assert.equal(p.dialogs.length, 0);
    Assert.equal(result.report.type, 'info');
    Assert.match(result.report.options.detail, /destination\/a.png/);
    Assert.match(result.report.options.detail, /destination\/b.png/);
    Assert.deepEqual(Array.from(result.report.options.buttons), ['确定']);
});

test('captures the main-process multi-selection before opening the target chooser', async (t) => {
    const p = fixture(t);
    const first = p.asset('a', 'source/a.png');
    p.asset('b', 'source/b.png');
    const selected = ['a', 'b'];
    p.editor.Selection = { getSelected: () => selected };
    const select = p.editor.Dialog.select;
    p.editor.Dialog.select = async (...args) => { selected.splice(1); return select(...args); };
    const result = await p.move([first]);
    Assert.equal(result.ok, true);
    Assert.deepEqual(p.moves.map((item) => item.uuid), ['a', 'b']);
});

test('continues a batch and releases the queue when moved files are confirmed before the write reply resolves', async (t) => {
    const p = fixture(t);
    const original = p.editor.Message.request;
    p.editor.Message.request = async (channel, method, ...args) => {
        const result = await original(channel, method, ...args);
        if (method === 'move-asset') return new Promise(() => {});
        return result;
    };
    const task = p.move([p.asset('a', 'source/a.png'), p.asset('b', 'source/b.png')]);
    const outcome = await Promise.race([task, new Promise((resolve) => setTimeout(() => resolve(null), 1000))]);
    Assert.ok(outcome, 'A confirmed move must not block on an absent write reply');
    Assert.equal(outcome.ok, true);
    Assert.equal(outcome.results.length, 2);
    Assert.equal((await p.move([p.asset('c', 'source/c.png')])).ok, true);
});

test('a non-responsive asset query ends with a failure report and does not block later operations', async (t) => {
    const p = fixture(t);
    const original = p.editor.Message.request;
    p.editor.Message.request = (channel, method, ...args) => args[0] === 'blocked' ? new Promise(() => {}) : original(channel, method, ...args);
    const outcome = await Promise.race([p.move([{ uuid: 'blocked' }]), new Promise((resolve) => setTimeout(() => resolve(null), 1000))]);
    Assert.ok(outcome, 'An unresponsive query must time out');
    Assert.equal(outcome.ok, false);
    Assert.equal((await p.move([p.asset('good', 'source/good.png')])).ok, true);
});

test('a query timeout does not prevent later files in the same batch from moving', async (t) => {
    const p = fixture(t);
    const original = p.editor.Message.request;
    p.editor.Message.request = (channel, method, ...args) => args[0] === 'blocked' ? new Promise(() => {}) : original(channel, method, ...args);
    const result = await p.move([{ uuid: 'blocked' }, p.asset('good', 'source/good.png')]);
    Assert.deepEqual(Array.from(result.results, (item) => item.ok), [false, true]);
});

test('waits for delayed UUID updates after the write response has already resolved', async (t) => {
    const p = fixture(t);
    const original = p.editor.Message.request;
    p.editor.Message.request = async (channel, method, ...args) => {
        if (method !== 'move-asset') return original(channel, method, ...args);
        setTimeout(() => original(channel, method, ...args), 25);
        return null;
    };
    const progress = [];
    const result = await p.move([p.asset('a', 'source/a.png'), p.asset('b', 'source/b.png')], { onProgress: (value) => progress.push(value) });
    Assert.equal(result.ok, true);
    Assert.equal(result.results.length, 2);
    Assert.ok(progress.some((value) => value.phase === 'moving' && value.index === 2 && value.total === 2));
    Assert.equal(progress[progress.length - 1].results.length, 2);
});

test('does not claim success when the queried destination file is absent on disk', async (t) => {
    const p = fixture(t);
    const originalRequest = p.editor.Message.request;
    p.editor.Message.request = async (channel, method, ...args) => {
        if (method !== 'move-asset') return originalRequest(channel, method, ...args);
        p.records.set('a', { uuid: 'a', url: args[1], file: Path.join(p.destination, 'a.png') });
        return undefined;
    };
    const result = await p.move([p.asset('a', 'a.png')]);
    Assert.equal(result.ok, false);
    Assert.equal(p.dialogs[0].type, 'error');
});

test('serializes concurrent batches so both calls choose distinct destination names', async (t) => {
    const p = fixture(t);
    const first = p.asset('first', 'a/icon.png');
    const second = p.asset('second', 'b/icon.png');
    const results = await Promise.all([p.move([first]), p.move([second])]);
    Assert.ok(results.every((result) => result.ok));
    Assert.deepEqual(p.moves.map((move) => move.url), ['db://assets/destination/icon.png', 'db://assets/destination/icon_1.png']);
});

test('verifies the moved UUID instead of trusting a successful-looking move response', async (t) => {
    const p = fixture(t);
    const originalRequest = p.editor.Message.request;
    p.editor.Message.request = async (channel, method, ...args) => (
        method === 'move-asset'
            ? { uuid: 'a', url: args[1] }
            : originalRequest(channel, method, ...args)
    );
    const result = await p.move([p.asset('a', 'a.png')]);
    Assert.equal(result.ok, false);
    Assert.equal(p.dialogs[0].type, 'error');
    Assert.match(p.dialogs[0].options.detail, /UUID/);
    Assert.equal(Fs.existsSync(Path.join(p.assets, 'a.png')), true);
});
