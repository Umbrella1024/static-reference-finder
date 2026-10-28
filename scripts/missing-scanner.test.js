'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Os = require('node:os');
const Path = require('node:path');
const { test } = require('node:test');
const { scanMissingReferences } = require('../missing-scanner');

const LOST = '11223344-5566-7788-99aa-bbccddeeff00';
const VALID = '99887766-5544-3322-1100-aabbccddeeff';
const ref = (uuid) => ({ __uuid__: uuid, __expectedType__: 'cc.Texture2D' });
function project(t) {
    const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'srf-missing-'));
    t.after(() => Fs.rmSync(root, { recursive: true, force: true }));
    const assets = Path.join(root, 'assets');
    Fs.mkdirSync(assets);
    const calls = [];
    const records = new Map([[VALID, { uuid: VALID }]]);
    function write(name, value, raw = false) {
        const file = Path.join(assets, name);
        Fs.mkdirSync(Path.dirname(file), { recursive: true });
        Fs.writeFileSync(file, raw ? value : JSON.stringify(value));
        return file;
    }
    return {
        root, assets, records, calls, write,
        scan: (options = {}) => scanMissingReferences(assets, Object.assign({
            queryTimeoutMs: 40,
            async resolveAsset(uuid) { calls.push(uuid); return records.get(uuid) || null; },
        }, options)),
    };
}
function prefab() {
    return [
        { __type__: 'cc.Prefab', data: { __id__: 1 } },
        { __type__: 'cc.Node', _name: 'Root', _parent: null, _children: [{ __id__: 2 }], _components: [{ __id__: 3 }] },
        { __type__: 'cc.Node', _name: 'Icon', _parent: { __id__: 1 }, _components: [{ __id__: 4 }] },
        { __type__: 'cc.Sprite', node: { __id__: 1 }, _spriteFrame: ref(LOST) },
        { __type__: 'cc.MeshRenderer', node: { __id__: 2 }, _materials: [ref(LOST), ref(VALID)], extra: ref(LOST) },
    ];
}

test('groups lost references by source file, preserving root/child nodes, components and fields without modifying files', async (t) => {
    const p = project(t);
    const file = p.write('ui.prefab', prefab());
    const before = Fs.readFileSync(file, 'utf8');
    p.write('surface.mtl', { __type__: 'cc.Material', _props: [{ mainTexture: ref(LOST), validTexture: ref(VALID) }] });
    const result = await p.scan();
    Assert.equal(result.groups.length, 2);
    const ui = result.groups.find((item) => item.path === 'assets/ui.prefab');
    Assert.deepEqual(ui.issues.map((item) => [item.nodePath, item.component, item.field]), [
        ['Root', 'cc.Sprite', '_spriteFrame'], ['Root/Icon', 'cc.MeshRenderer', '_materials[0]'], ['Root/Icon', 'cc.MeshRenderer', 'extra'],
    ]);
    const material = result.groups.find((item) => item.name === 'surface.mtl');
    Assert.equal(material.issues[0].field, '_props[0].mainTexture');
    Assert.equal(result.missingCount, 4);
    Assert.equal(p.calls.filter((uuid) => uuid === LOST).length, 1);
    Assert.equal(Fs.readFileSync(file, 'utf8'), before);
});

test('checks complete subresource identifiers and retains valid internal assets, empty slots and ordinary UUID strings', async (t) => {
    const p = project(t);
    p.records.set(`${VALID}@good`, { uuid: `${VALID}@good`, readonly: true, file: 'virtual/internal/texture' });
    p.records.set('internal-texture', { uuid: 'internal-texture', readonly: true });
    p.write('data.asset', { gone: ref(`${VALID}@gone`), kept: ref(`${VALID}@good`), internal: ref('internal-texture'), empty: null, cleared: ref(''), plain: LOST });
    p.write('data.asset.meta', { uuid: LOST, userData: { text: LOST }, subMetas: { child: { uuid: LOST } } });
    const result = await p.scan();
    Assert.equal(result.missingCount, 1);
    Assert.equal(result.groups[0].issues[0].uuid, `${VALID}@gone`);
    Assert.ok(p.calls.includes(`${VALID}@gone`));
    Assert.equal(p.calls.includes(LOST), false);
});

test('shared serialized objects belong to each actual owner and cross-component links do not invent node paths', async (t) => {
    const p = project(t);
    const entries = prefab();
    entries[3] = { __type__: 'cc.A', node: { __id__: 1 }, related: { __id__: 4 }, shared: { __id__: 5 } };
    entries[4] = { __type__: 'cc.B', node: { __id__: 2 }, shared: { __id__: 5 } };
    entries.push({ __type__: 'cc.Shared', texture: ref(LOST), loop: { __id__: 5 } });
    p.write('shared.scene', entries);
    const result = await p.scan();
    Assert.deepEqual(result.groups[0].issues.map((item) => [item.nodePath, item.field]), [['Root', 'shared.texture'], ['Root/Icon', 'shared.texture']]);
});

test('node-owned and unowned prefab references are reported without guessing paths', async (t) => {
    const p = project(t);
    p.write('node.prefab', [
        { __type__: 'cc.Node', _name: 'Root', _parent: null, _prefab: { __id__: 1 } },
        { __type__: 'cc.PrefabInfo', asset: ref(LOST) },
        { __type__: 'cc.Unknown', texture: ref(LOST) },
    ]);
    const result = await p.scan();
    Assert.deepEqual(result.groups[0].issues.map((item) => item.nodePath), ['Root', '']);
    Assert.equal(result.groups[0].nodeResource, true);
});

test('query exceptions, timeouts, malformed files and absent disk files are distinguished from proven missing UUIDs', async (t) => {
    const p = project(t);
    p.write('broken.prefab', '{bad', true);
    p.write('query.mtl', { missing: ref(LOST), rejected: ref('rejected'), pending: ref('pending'), malformed: ref('malformed'), goneFile: ref('disk-gone') });
    const result = await p.scan({ resolveAsset: async (uuid) => {
        if (uuid === 'rejected') throw new Error('AssetDB unavailable');
        if (uuid === 'pending') return new Promise(() => {});
        if (uuid === 'malformed') return {};
        if (uuid === 'disk-gone') return { uuid, file: Path.join(p.assets, 'deleted.png') };
        return null;
    } });
    Assert.equal(result.missingCount, 2);
    Assert.equal(result.skipped, 2);
    Assert.ok(result.warnings.some((message) => message.includes('AssetDB unavailable')));
    Assert.ok(result.warnings.some((message) => /pending/.test(message)));
    Assert.equal(result.complete, false);
});

test('scans JSON content with a custom extension and Meta references while ignoring binary files, cache folders and links', async (t) => {
    const p = project(t);
    p.write('binary.png', Buffer.from([0, 1, 2, 3]), true);
    p.write('custom.resource', { texture: ref(LOST) });
    p.write('custom.resource.meta', { uuid: VALID, userData: { texture: ref(LOST) } });
    p.write('.git/no.prefab', { texture: ref(LOST) });
    Fs.symlinkSync(Path.join(p.assets, 'custom.resource'), Path.join(p.assets, 'linked.asset'));
    const result = await p.scan();
    Assert.equal(result.missingCount, 2);
    Assert.deepEqual(result.groups.map((group) => group.path), ['assets/custom.resource']);
    Assert.equal(result.groups[0].issues[1].source, 'assets/custom.resource.meta');
});

test('ordinary assets folders named library or temp are scanned instead of being mistaken for project caches', async (t) => {
    const p = project(t);
    p.write('temp/ui.prefab', { texture: ref(LOST) });
    p.write('library/nested/mat.mtl', { texture: ref(LOST) });
    const result = await p.scan();
    Assert.equal(result.missingCount, 2);
    Assert.deepEqual(result.groups.map((group) => group.path), ['assets/library/nested/mat.mtl', 'assets/temp/ui.prefab']);
});

test('cancels while an AssetDB query is pending without emitting final stale results', async (t) => {
    const p = project(t);
    p.write('cancel.prefab', { texture: ref(LOST) });
    let current = true;
    const progress = [];
    const result = await p.scan({
        queryTimeoutMs: 1000,
        isCurrent: () => current,
        resolveAsset: () => { current = false; return new Promise(() => {}); },
        onProgress: (payload) => progress.push(payload),
    });
    Assert.equal(result, null);
    Assert.equal(progress.some((payload) => payload.phase === 'completed'), false);
});
