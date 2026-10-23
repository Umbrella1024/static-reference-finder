'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const TARGET = '11223344-5566-7788-99aa-bbccddeeff00';

function project(t, language = 'zh') {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'static-reference-finder-test-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const assets = Path.join(root, 'assets');
    Fs.mkdirSync(assets);
    Fs.mkdirSync(Path.join(root, 'library'));
    const dependencies = { uuid: {}, path: {}, url: {} };
    const messages = [];
    const broadcasts = [];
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
            broadcast(name, payload) { broadcasts.push(payload); },
        },
    };
    Vm.runInNewContext(source, { module, exports: module.exports, require: createRequire(Path.join(__dirname, '../main.js')), Editor: editor, console, setImmediate, setTimeout, Buffer });
    function write(name, content) {
        const file = Path.join(assets, name);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        Fs.writeFileSync(file, content);
        return file;
    }
    write('target.png', Buffer.from([0, 1, 2]));
    return {
        root, assets, dependencies, messages, broadcasts, write, meta,
        methods: module.exports.methods,
        async scan(uuid = TARGET) {
            Fs.writeFileSync(Path.join(root, 'library/.assets-dependency.json'), JSON.stringify(dependencies));
            return module.exports.methods.findReferences({ uuid, file: Path.join(assets, 'target.png'), url: 'db://assets/target.png' });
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

test('reports collection and scanned counts every 100 files even when no references are found', async (t) => {
    const p = project(t);
    for (let index = 0; index < 205; index += 1) {
        p.write(`file-${String(index).padStart(3, '0')}.json`, '{}');
    }
    const result = await p.scan();
    const progress = p.broadcasts.filter((item) => item.scanning && item.phase === 'scanning');
    Assert.ok(p.broadcasts.some((item) => item.phase === 'collecting' && item.scanned === 100));
    Assert.deepEqual(progress.map((item) => item.scanned), [0, 100, 200, 206]);
    Assert.ok(progress.every((item) => item.total === 206 && item.found === 0));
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
