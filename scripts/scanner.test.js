'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const TARGET = '11223344-5566-7788-99aa-bbccddeeff00';

function project(t, language = 'zh', hooks = {}) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'static-reference-finder-test-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const assets = Path.join(root, 'assets');
    Fs.mkdirSync(assets);
    Fs.mkdirSync(Path.join(root, 'library'));
    const dependencies = { uuid: {}, path: {}, url: {} };
    const messages = [];
    const broadcasts = [];
    const assetReads = [];
    const directoryReads = [];
    const module = { exports: {} };
    const source = Fs.readFileSync(Path.join(__dirname, '../main.js'), 'utf8');
    const meta = { uuid: TARGET, subMetas: {} };
    const editor = {
        I18n: { getLanguage: () => language, t: (key) => key },
        Project: { path: root },
        Panel: { open() {} },
        Selection: { clear() {}, select() {} },
        Utils: { UUID: { compressUUID: () => '11I jRFVmd4iZqrvM3e7/AA'.replace(/ /g, '') } },
        Message: {
            async request(channel, method, ...args) {
                messages.push({ channel, method, args });
                switch (method) {
                    case 'query-asset-meta': return meta;
                    case 'query-uuid': return `uuid:${Path.basename(args[0])}`;
                    case 'query-url': return `db://assets/${args[0].replace('uuid:', '')}`;
                    case 'open-asset':
                    case 'open-scene': return;
                    default: throw new Error(`Unexpected request: ${method}`);
                }
            },
            broadcast(name, payload) {
                broadcasts.push(payload);
                if (hooks.onBroadcast) hooks.onBroadcast(payload);
            },
        },
    };
    const nativeRequire = createRequire(Path.join(__dirname, '../main.js'));
    const fileSystem = Object.assign({}, Fs, {
        promises: Object.assign({}, Fs.promises, {
            async readdir(file, ...args) {
                directoryReads.push(Path.relative(assets, file).replace(/\\/g, '/'));
                if (hooks.onReadDirectory) await hooks.onReadDirectory(file);
                return Fs.promises.readdir(file, ...args);
            },
        }),
        createReadStream(file, ...args) {
            assetReads.push(Path.relative(assets, file).replace(/\\/g, '/'));
            return Fs.createReadStream(file, ...args);
        },
    });
    Vm.runInNewContext(source, { module, exports: module.exports, require: (id) => id === 'fs' ? fileSystem : nativeRequire(id), Editor: editor, console, setImmediate, setTimeout, Buffer });
    function write(name, content) {
        const file = Path.join(assets, name);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        Fs.writeFileSync(file, content);
        return file;
    }
    write('target.png', Buffer.from([0, 1, 2]));
    return {
        root, assets, dependencies, messages, broadcasts, write, meta, assetReads, directoryReads,
        methods: module.exports.methods,
        async scan(uuid = TARGET, targetName = 'target.png') {
            Fs.writeFileSync(Path.join(root, 'library/.assets-dependency.json'), JSON.stringify(dependencies));
            return module.exports.methods.findReferences({ uuid, file: Path.join(assets, targetName), url: `db://assets/${targetName}` });
        },
    };
}

test('scans all resource extensions and labels material, animation, atlas and custom results correctly', async (t) => {
    const p = project(t);
    for (const name of ['a.prefab', 'b.scene', 'c.mtl', 'd.anim', 'e.pac', 'f.json', 'g.customasset']) {
        p.write(name, JSON.stringify({ reference: { __uuid__: TARGET } }));
    }
    p.write('unrelated.mtl', '{"__uuid__":"another-resource"}');
    const result = await p.scan();
    Assert.equal(result.ok, true);
    Assert.deepEqual(Array.from(result.results, (item) => item.name), [
        'a.prefab', 'b.scene', 'c.mtl', 'd.anim', 'e.pac', 'f.json', 'g.customasset',
    ]);
    Assert.equal(result.results[2].kind, '材质');
    Assert.equal(result.results[3].kind, '动画');
    Assert.equal(result.results[6].kind, '.customasset');
});

test('scans nearby directories out to the owning bundle before other bundles in descending priority', async (t) => {
    const p = project(t);
    const reference = JSON.stringify({ __uuid__: TARGET });
    p.write('packs/own.meta', JSON.stringify({ userData: { isBundle: true, priority: 0 } }));
    p.write('packs/own/texture/icons/target.png', Buffer.from([0]));
    const paths = [
        'packs/own/texture/icons/local.prefab',
        'packs/own/texture/icons/child/deep.prefab',
        'packs/own/texture/parent.prefab',
        'packs/own/prefab/sibling.prefab',
        'packs/z-high/high.prefab',
        'packs/a-low/low.prefab',
        'outside/remaining.prefab',
    ];
    paths.forEach((file) => p.write(file, reference));
    p.write('packs/z-high.meta', JSON.stringify({ userData: { isBundle: true, priority: 6 } }));
    p.write('packs/a-low.meta', JSON.stringify({ userData: { isBundle: true, priority: 2 } }));

    const result = await p.scan(TARGET, 'packs/own/texture/icons/target.png');
    Assert.equal(result.ok, true);
    Assert.deepEqual(p.assetReads.filter((file) => file.endsWith('.prefab')), paths);
    Assert.equal(result.scanned, 9);
    Assert.equal(new Set(p.assetReads).size, p.assetReads.length);
    Assert.equal(new Set(p.directoryReads).size, p.directoryReads.length);
    Assert.equal(result.found, paths.length);
});

test('publishes a small nearby result before collecting unrelated bundle directories', async (t) => {
    let observedEarlyResult = false;
    const p = project(t, 'zh', {
        onBroadcast(payload) {
            if (payload.scanning && payload.results.some((item) => item.name === 'near.prefab')) {
                observedEarlyResult = true;
                Assert.ok(!p.directoryReads.includes('far'));
                Assert.ok(!p.assetReads.includes('far/later.prefab'));
            }
        },
    });
    p.write('near.meta', JSON.stringify({ userData: { isBundle: true } }));
    p.write('near/target.png', Buffer.from([0]));
    p.write('near/near.prefab', JSON.stringify({ __uuid__: TARGET }));
    p.write('far.meta', JSON.stringify({ userData: { isBundle: true, priority: 9 } }));
    p.write('far/later.prefab', '{}');
    const result = await p.scan(TARGET, 'near/target.png');
    Assert.equal(result.ok, true);
    Assert.equal(observedEarlyResult, true);
});

test('orders nested and arbitrary-location bundles independently and keeps non-bundle references', async (t) => {
    const p = project(t);
    const reference = JSON.stringify({ __uuid__: TARGET });
    for (const [directory, priority] of [['outer', 9], ['outer/nested', 2], ['custom/location', 6], ['disabled', 20]]) {
        p.write(`${directory}.meta`, JSON.stringify({ userData: { isBundle: directory !== 'disabled', priority } }));
    }
    const paths = [
        'outer/outer.prefab', 'custom/location/custom.prefab', 'outer/nested/nested.prefab',
        'disabled/normal.prefab', 'missing-meta/plain.prefab',
    ];
    paths.forEach((file) => p.write(file, reference));
    // An external target has no local search area; all project bundles precede ordinary folders.
    const result = await p.methods.findReferences({ uuid: TARGET, file: Path.join(p.root, 'external.png') });
    Assert.equal(result.ok, true);
    Assert.deepEqual(p.assetReads.filter((file) => file.endsWith('.prefab')), paths);
    Assert.equal(result.found, 5);
    Assert.equal(new Set(p.assetReads).size, p.assetReads.length);
});

test('sorts equal and missing priorities by path, preserving zero and built-in resources priority', async (t) => {
    const p = project(t);
    const reference = JSON.stringify({ __uuid__: TARGET });
    const settings = [
        ['z-high', 9], ['a-equal', 3], ['b-equal', 3], ['c-zero', 0], ['d-missing'], ['e-invalid', 'bad'],
    ];
    for (const [directory, priority] of settings) {
        p.write(`${directory}.meta`, JSON.stringify({ userData: { isBundle: true, priority } }));
        p.write(`${directory}/ref.prefab`, reference);
    }
    p.write('resources/ref.prefab', reference);
    const result = await p.methods.findReferences({ uuid: TARGET, file: Path.join(p.root, 'external.png') });
    Assert.equal(result.ok, true);
    Assert.deepEqual(p.assetReads.filter((file) => file.endsWith('.prefab')), [
        'z-high/ref.prefab', 'resources/ref.prefab', 'a-equal/ref.prefab', 'b-equal/ref.prefab',
        'c-zero/ref.prefab', 'd-missing/ref.prefab', 'e-invalid/ref.prefab',
    ]);
});

test('resources outside bundles expand locally without scanning bundles before their priority turn', async (t) => {
    const p = project(t);
    const reference = JSON.stringify({ __uuid__: TARGET });
    const paths = ['scripts/ui/local.prefab', 'scripts/parent.prefab', 'other/plain.prefab', 'pack/ref.prefab'];
    paths.forEach((file) => p.write(file, reference));
    p.write('scripts/ui/target.png', Buffer.from([0]));
    p.write('pack.meta', JSON.stringify({ userData: { isBundle: true, priority: 5 } }));
    const result = await p.scan(TARGET, 'scripts/ui/target.png');
    Assert.equal(result.ok, true);
    Assert.deepEqual(p.assetReads.filter((file) => file.endsWith('.prefab')), paths);
    Assert.equal(result.found, 4);
});

test('excluded cache directory names do not hide ordinary resource files with the same names', async (t) => {
    const p = project(t);
    const reference = JSON.stringify({ __uuid__: TARGET });
    for (const name of ['temp', 'library', '.git']) p.write(`normal/${name}`, reference);
    p.write('skipped/temp/cache.prefab', reference);
    p.write('skipped/library/cache.prefab', reference);
    const result = await p.scan();
    Assert.equal(result.ok, true);
    Assert.deepEqual(Array.from(result.results, (item) => item.path), [
        'assets/normal/.git', 'assets/normal/library', 'assets/normal/temp',
    ]);
});

test('a newer scan cancels an older task waiting in bundle discovery without stale broadcasts', async (t) => {
    let unblock;
    let entered;
    const waiting = new Promise((resolve) => { entered = resolve; });
    const blocked = new Promise((resolve) => { unblock = resolve; });
    let hasBlocked = false;
    const p = project(t, 'zh', {
        async onReadDirectory(file) {
            if (!hasBlocked && Path.basename(file) === 'far') {
                hasBlocked = true;
                entered();
                await blocked;
            }
        },
    });
    t.after(() => unblock());
    p.write('near.meta', JSON.stringify({ userData: { isBundle: true } }));
    p.write('near/target.png', Buffer.from([0]));
    p.write('near/ref.prefab', JSON.stringify({ __uuid__: TARGET }));
    p.write('far/ref.prefab', JSON.stringify({ __uuid__: TARGET }));
    const oldScan = p.scan(TARGET, 'near/target.png');
    await waiting;
    const latest = await p.scan(TARGET, 'near/target.png');
    unblock();
    await oldScan;
    Assert.equal(latest.ok, true);
    Assert.equal(latest.scanId, 2);
    Assert.equal(latest.found, 2);
    const newScanStarted = p.broadcasts.findIndex((item) => item.scanId === 2);
    Assert.ok(p.broadcasts.slice(newScanStarted).every((item) => item.scanId === 2));
});

test('Windows target path casing does not duplicate directories or report the target as its own reference', {
    skip: process.platform !== 'win32',
}, async (t) => {
    const p = project(t);
    p.write('near.meta', JSON.stringify({ userData: { isBundle: true } }));
    p.write('near/target.prefab', JSON.stringify({ __uuid__: TARGET }));
    p.write('near/ref.prefab', JSON.stringify({ __uuid__: TARGET }));
    const result = await p.methods.findReferences({
        uuid: TARGET,
        file: Path.join(p.assets, 'near/target.prefab').toUpperCase(),
        url: 'db://assets/near/target.prefab',
    });
    Assert.equal(result.ok, true);
    Assert.equal(result.scanned, 3);
    Assert.deepEqual(Array.from(result.results, (item) => item.path), ['assets/near/ref.prefab']);
});

test('reports node paths for prefab references and omits them when no node can be located', async (t) => {
    const p = project(t);
    p.write('located.prefab', JSON.stringify([
        {
            __type__: 'cc_Node',
            _name: 'Canvas',
            _parent: null,
            _children: [{ __id__: 1 }, { __id__: 2 }],
            _components: [{ __id__: 5 }],
        },
        {
            __type__: 'cc_Node',
            _name: 'Icon',
            _parent: { __id__: 0 },
            _children: [],
            _components: [{ __id__: 3 }],
        },
        {
            __type__: 'cc_Node',
            _name: 'Badge',
            _parent: { __id__: 0 },
            _children: [],
            _components: [{ __id__: 4 }],
        },
        {
            __type__: 'cc.Sprite',
            node: { __id__: 1 },
            _spriteFrame: { __uuid__: TARGET },
        },
        {
            __type__: 'cc.Sprite',
            node: { __id__: 2 },
            _spriteFrame: { __uuid__: TARGET },
        },
        {
            __type__: 'cc.Sprite',
            node: { __id__: 0 },
            _spriteFrame: { __uuid__: TARGET },
        },
    ]));
    p.write('unlocated.scene', JSON.stringify({ reference: { __uuid__: TARGET } }));
    p.write('component-link.prefab', JSON.stringify([
        {
            __type__: 'cc_Node',
            _name: 'Canvas',
            _parent: null,
            _children: [{ __id__: 1 }, { __id__: 2 }],
            _components: [],
        },
        {
            __type__: 'cc_Node',
            _name: 'UsesOtherComponent',
            _parent: { __id__: 0 },
            _children: [],
            _components: [{ __id__: 3 }],
        },
        {
            __type__: 'cc_Node',
            _name: 'Target',
            _parent: { __id__: 0 },
            _children: [],
            _components: [{ __id__: 4 }],
        },
        {
            __type__: 'cc.Custom',
            node: { __id__: 1 },
            relatedComponent: { __id__: 4 },
        },
        {
            __type__: 'cc.Sprite',
            node: { __id__: 2 },
            _spriteFrame: { __uuid__: TARGET },
        },
    ]));

    const result = await p.scan();
    const located = result.results.find((item) => item.name === 'located.prefab');
    const unlocated = result.results.find((item) => item.name === 'unlocated.scene');
    const linked = result.results.find((item) => item.name === 'component-link.prefab');
    Assert.deepEqual(Array.from(located.nodePaths), ['Canvas/Badge', 'Canvas/Icon']);
    Assert.equal(Object.prototype.hasOwnProperty.call(unlocated, 'nodePaths'), false);
    Assert.deepEqual(Array.from(linked.nodePaths), ['Canvas/Target']);
});

test('meta userData references resolve to the owning resource without counting UUID declarations as uses', async (t) => {
    const p = project(t);
    p.write('atlas.pac', '{}');
    p.write('atlas.pac.meta', JSON.stringify({ uuid: 'atlas-id', userData: { texture: TARGET } }));
    p.write('target.png.meta', JSON.stringify({ uuid: TARGET, subMetas: { own: { uuid: `${TARGET}@own`, userData: {} } } }));
    const result = await p.scan();
    Assert.deepEqual(Array.from(result.results, (item) => item.name), ['atlas.pac']);
});

test('import dependencies find binary and path-based resources and deduplicate source and meta matches', async (t) => {
    const p = project(t);
    const model = p.write('model.fbx', Buffer.from([0, 7, 4]));
    const skeleton = p.write('spine.skel', Buffer.from([0, 1, 2]));
    const atlas = p.write('images.atlas', 'target.png');
    const material = p.write('mat.mtl', JSON.stringify({ __uuid__: `${TARGET}@texture` }));
    p.write('mat.mtl.meta', JSON.stringify({ userData: { texture: TARGET } }));
    p.dependencies.uuid[`${model}@mesh`] = [`${TARGET}@texture`];
    p.dependencies.path[skeleton] = [Path.join(p.assets, 'target.png')];
    p.dependencies.url[atlas] = ['db://assets/target.png'];
    p.dependencies.uuid[material] = [TARGET];
    const result = await p.scan();
    Assert.deepEqual(Array.from(result.results, (item) => item.name), ['images.atlas', 'mat.mtl', 'model.fbx', 'spine.skel']);
    Assert.equal(result.results[2].kind, '模型');
});

test('selected subresources do not match sibling subresources', async (t) => {
    const p = project(t);
    p.write('correct.mtl', JSON.stringify({ __uuid__: `${TARGET}@texture` }));
    p.write('sibling.mtl', JSON.stringify({ __uuid__: `${TARGET}@spriteFrame` }));
    const result = await p.scan(`${TARGET}@texture`);
    Assert.deepEqual(Array.from(result.results, (item) => item.name), ['correct.mtl']);
});

test('compressed script type references and direct UUID values are scanned in arbitrary text assets', async (t) => {
    const p = project(t);
    p.write('script-owner.prefab', JSON.stringify({ __type__: '11IjRFVmd4iZqrvM3e7/AA' }));
    p.write('config.json', JSON.stringify({ texture: TARGET }));
    const result = await p.scan();
    Assert.deepEqual(Array.from(result.results, (item) => item.name), ['config.json', 'script-owner.prefab']);
});

test('all non-scene resource results use asset-db open-asset', async (t) => {
    const p = project(t);
    for (const name of ['mat.mtl', 'clip.anim', 'pack.pac', 'custom.asset', 'level.scene']) {
        await p.methods.openResult({ uuid: name, file: Path.join(p.assets, name) });
    }
    Assert.deepEqual(p.messages.map(({ channel, method }) => [channel, method]), [
        ['asset-db', 'open-asset'], ['asset-db', 'open-asset'], ['asset-db', 'open-asset'],
        ['asset-db', 'open-asset'], ['scene', 'open-scene'],
    ]);
});

test('missing importer cache still finds text references and reports incomplete binary/path coverage', async (t) => {
    const p = project(t);
    p.write('mat.mtl', JSON.stringify({ __uuid__: TARGET }));
    const result = await p.methods.findReferences({ uuid: TARGET, file: Path.join(p.assets, 'target.png'), url: 'db://assets/target.png' });
    Assert.equal(result.ok, true);
    Assert.deepEqual(Array.from(result.results, (item) => item.name), ['mat.mtl']);
    Assert.match(result.warnings[0], /二进制和路径引用可能不完整/);
});

test('reports scanned counts every 100 files without requiring an upfront project file total', async (t) => {
    const p = project(t);
    for (let index = 0; index < 205; index += 1) {
        p.write(`file-${String(index).padStart(3, '0')}.json`, '{}');
    }
    const result = await p.scan();
    const progress = p.broadcasts.filter((item) => item.scanning && item.phase === 'scanning');
    Assert.ok(!p.broadcasts.some((item) => item.phase === 'collecting' && item.scanned > 0));
    Assert.deepEqual(progress.map((item) => item.scanned), [0, 100, 200, 206]);
    Assert.deepEqual(progress.map((item) => item.total), [0, 0, 0, 206]);
    Assert.ok(progress.every((item) => item.found === 0));
    Assert.equal(result.scanned, 206);
    Assert.equal(result.found, 0);
});

test('count-only progress updates retain all sparse result batches without duplicating them', async (t) => {
    const p = project(t);
    for (let index = 0; index < 205; index += 1) {
        p.write(`file-${String(index).padStart(3, '0')}.json`, [5, 150, 204].includes(index)
            ? JSON.stringify({ __uuid__: TARGET }) : '{}');
    }
    const result = await p.scan();
    const progress = p.broadcasts.filter((item) => item.scanning && item.phase === 'scanning');
    Assert.deepEqual(progress.map((item) => item.scanned), [0, 100, 200, 206]);
    Assert.deepEqual(progress.map((item) => item.found), [0, 1, 2, 3]);
    Assert.deepEqual(progress.flatMap((item) => Array.from(item.results, (entry) => entry.name)), [
        'file-005.json', 'file-150.json', 'file-204.json',
    ]);
    Assert.equal(result.found, 3);
});

test('English editor receives English resource kinds, errors and importer warnings', async (t) => {
    const p = project(t, 'en');
    p.write('mat.mtl', JSON.stringify({ __uuid__: TARGET }));
    const result = await p.methods.findReferences({ uuid: TARGET, file: Path.join(p.assets, 'target.png'), url: 'db://assets/target.png' });
    Assert.equal(result.results[0].kind, 'Material');
    Assert.match(result.warnings[0], /binary and path references may be incomplete/);
    const failed = await p.methods.findReferences({});
    Assert.equal(failed.error, 'Cannot get the asset UUID. Make sure the asset has finished importing.');
});
