'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

function fixture(t) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'duplicate-resources-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const assets = Path.join(root, 'assets');
    Fs.mkdirSync(assets);
    function write(name, data) {
        const file = Path.join(assets, name);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        Fs.writeFileSync(file, data);
        return file;
    }
    return { root, assets, write };
}

function scanner(overrides = {}) {
    const filename = Path.join(__dirname, '../duplicate-scanner.js');
    const module = { exports: {} };
    const nativeRequire = createRequire(filename);
    Vm.runInNewContext(Fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, Buffer, setImmediate,
        require: (name) => overrides[name] || nativeRequire(name),
    });
    return module.exports;
}

function groups(result) {
    return Array.from(result.groups, (group) => Array.from(group.files, (file) => file.path));
}

test('finds renamed binary copies across folders, excluding Meta and same-name different content', async (t) => {
    const p = fixture(t);
    const binary = Buffer.from([0, 4, 8, 12]);
    p.write('one/icon.png', binary);
    p.write('two/renamed.bin', binary);
    p.write('three/icon.png', Buffer.from([0, 4, 8, 13]));
    p.write('one/icon.png.meta', 'different uuid');
    p.write('two/renamed.bin.meta', 'different uuid');
    p.write('unique.large', Buffer.alloc(123));
    const result = await scanner().scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), [['assets/one/icon.png', 'assets/two/renamed.bin']]);
    Assert.equal(result.scanned, 4);
    Assert.equal(result.hashed, 3);
    Assert.equal(result.duplicateFiles, 2);
    Assert.equal(result.reclaimableBytes, 4);
    Assert.equal(result.skipped, 0);
});

test('groups multiple copies and empty files, ordered by reclaimable bytes', async (t) => {
    const p = fixture(t);
    for (const name of ['a.dat', 'b.dat', 'c.dat']) p.write(name, Buffer.alloc(140000, 7));
    p.write('empty-a.txt', '');
    p.write('empty-b.txt', '');
    const result = await scanner().scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), [
        ['assets/a.dat', 'assets/b.dat', 'assets/c.dat'],
        ['assets/empty-a.txt', 'assets/empty-b.txt'],
    ]);
    Assert.equal(result.reclaimableBytes, 280000);
    Assert.equal(result.groups[0].size, 140000);
});

test('excludes auto-atlas PAC placeholders before hashing while still finding image copies', async (t) => {
    const p = fixture(t);
    const placeholder = '{\n    "__type__": "cc.SpriteAtlas"\n}\n';
    p.write('one/auto-atlas.pac', placeholder);
    p.write('two/renamed.PAC', placeholder);
    p.write('ordinary.json', placeholder);
    p.write('one/icon.png', Buffer.from([0, 7, 8]));
    p.write('two/copied.png', Buffer.from([0, 7, 8]));
    const result = await scanner().scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), [['assets/one/icon.png', 'assets/two/copied.png']]);
    Assert.equal(result.scanned, 3);
    Assert.equal(result.hashed, 2);
    Assert.equal(result.duplicateFiles, 2);
    Assert.equal(result.reclaimableBytes, 3);
    Assert.equal(result.skipped, 0);
});

test('compares bytes even when different same-size files have the same reported hash', async (t) => {
    const p = fixture(t);
    p.write('a.bin', 'ABC');
    p.write('b.bin', 'XYZ');
    p.write('c.bin', 'ABC');
    const fakeCrypto = { createHash: () => ({ update() {}, digest: () => 'forced-collision' }) };
    const result = await scanner({ crypto: fakeCrypto }).scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), [['assets/a.bin', 'assets/c.bin']]);
});

test('does not read content for unique sizes and excludes cache folders and links', async (t) => {
    const p = fixture(t);
    p.write('a.txt', 'one');
    p.write('b.txt', 'four');
    p.write('temp/ignored.bin', 'one');
    p.write('library/ignored.bin', 'one');
    Fs.symlinkSync(Path.join(p.assets, 'temp'), Path.join(p.assets, 'linked'), 'junction');
    const result = await scanner({ crypto: { createHash() { throw new Error('Unique files must not be hashed'); } } }).scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), []);
    Assert.equal(result.scanned, 2);
    Assert.equal(result.hashed, 0);
});

test('reports progress and cancels during hashing without returning stale results', async (t) => {
    const p = fixture(t);
    p.write('a.bin', Buffer.alloc(200000, 1));
    p.write('b.bin', Buffer.alloc(200000, 1));
    let current = true;
    const phases = [];
    const result = await scanner().scanDuplicates(p.assets, {
        isCurrent: () => current,
        onProgress(payload) {
            phases.push(payload.phase);
            if (payload.phase === 'hashing') current = false;
        },
    });
    Assert.equal(result, null);
    Assert.ok(phases.includes('collecting'));
    Assert.ok(phases.includes('hashing'));
});

test('skips files changed or removed while scanning and surfaces incomplete coverage', async (t) => {
    const p = fixture(t);
    const file = p.write('a.bin', 'same');
    p.write('b.bin', 'same');
    let removed = false;
    const result = await scanner().scanDuplicates(p.assets, {
        onProgress(payload) {
            if (payload.phase === 'hashing' && !removed) {
                removed = true;
                Fs.unlinkSync(file);
            }
        },
    });
    Assert.deepEqual(groups(result), []);
    Assert.equal(result.skipped, 1);
    Assert.ok(result.warnings.some((warning) => warning.includes('assets/a.bin')));
});

test('losing a comparison representative still finds the remaining unchanged copies', async (t) => {
    const p = fixture(t);
    const first = p.write('a.bin', 'same');
    p.write('b.bin', 'same');
    p.write('c.bin', 'same');
    let removed = false;
    const result = await scanner().scanDuplicates(p.assets, {
        onProgress(payload) {
            if (payload.phase === 'comparing' && !removed) {
                removed = true;
                Fs.unlinkSync(first);
            }
        },
    });
    Assert.deepEqual(groups(result), [['assets/b.bin', 'assets/c.bin']]);
    Assert.equal(result.skipped, 1);
});

test('cancelling an active file read closes its stream', async (t) => {
    const p = fixture(t);
    p.write('a.bin', Buffer.alloc(300000, 1));
    p.write('b.bin', Buffer.alloc(300000, 1));
    let current = true;
    const streams = [];
    const fsWrapper = Object.assign({}, Fs, {
        createReadStream(...args) {
            const stream = Fs.createReadStream(...args);
            streams.push(stream);
            stream.once('data', () => { current = false; });
            return stream;
        },
    });
    const result = await scanner({ fs: fsWrapper }).scanDuplicates(p.assets, { isCurrent: () => current });
    Assert.equal(result, null);
    Assert.equal(streams.length, 1);
    Assert.equal(streams[0].destroyed, true);
});

test('retries a valid candidate if its representative disappears between stat and opening the file', async (t) => {
    const p = fixture(t);
    const first = p.write('a.bin', 'same');
    p.write('b.bin', 'same');
    p.write('c.bin', 'same');
    let removed = false;
    const fsWrapper = Object.assign({}, Fs, {
        promises: Object.assign({}, Fs.promises, {
            async open(file, ...args) {
                if (file === first && !removed) { removed = true; Fs.unlinkSync(first); }
                return Fs.promises.open(file, ...args);
            },
        }),
    });
    const result = await scanner({ fs: fsWrapper }).scanDuplicates(p.assets);
    Assert.deepEqual(groups(result), [['assets/b.bin', 'assets/c.bin']]);
    Assert.equal(result.skipped, 1);
    Assert.ok(result.warnings[0].startsWith('assets/a.bin:'));
});
