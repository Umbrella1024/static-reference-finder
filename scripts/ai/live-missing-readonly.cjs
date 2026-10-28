'use strict';
const Http = require('http');
const Fs = require('fs');
const Path = require('path');
const Assert = require('assert/strict');
const Os = require('os');
const Scanner = require('../../missing-scanner');
process.chdir(Path.resolve(__dirname, '../../../..'));
let sequence = 0;
function rpc(method, params) {
    return new Promise((resolve, reject) => {
        const request = Http.request('http://127.0.0.1:3000/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, timeout: 10000 }, (response) => {
            let body = '';
            response.on('data', (chunk) => { body += chunk; });
            response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
        });
        request.on('timeout', () => request.destroy(new Error('MCP timeout')));
        request.on('error', reject);
        request.end(JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }));
    });
}
async function call(name, args) {
    const response = await rpc('tools/call', { name, arguments: args });
    const text = response.result && response.result.content.find((item) => item.type === 'text');
    if (!text) throw new Error(JSON.stringify(response));
    return JSON.parse(text.text);
}
(async () => {
    const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'missing-reference-readonly', version: '1' } });
    const list = await rpc('tools/list', {});
    const info = await call('debug_system', { action: 'getEditorInfo' });
    Assert.ok(init.result.protocolVersion && list.result.tools.length);
    Assert.equal(Fs.realpathSync(info.data.projectPath), Fs.realpathSync(process.cwd()));
    console.log('VERIFIED_PROJECT', info.data.projectPath);
    const directory = 'assets/bundle/common/texture/icon';
    const sourceMeta = Path.join(directory, Fs.readdirSync(directory).find((name) => name.endsWith('.png.meta')));
    const meta = JSON.parse(Fs.readFileSync(sourceMeta, 'utf8'));
    const child = Object.values(meta.subMetas || {}).find((value) => value.uuid);
    const missing = '00000000-0000-4000-8000-000000000009';
    const uuids = [meta.uuid, child && child.uuid, `${meta.uuid}@srfmissingprobe`, missing].filter(Boolean);
    for (const uuid of uuids) console.log('QUERY_RESULT', uuid, JSON.stringify(await call('asset_query', { action: 'getInfo', assetUuid: uuid })));
    const materialList = await call('asset_query', { action: 'queryByType', assetType: 'cc.Material' });
    const internal = materialList.data && materialList.data.assets.find((asset) => asset.path && asset.path.startsWith('db://internal/'));
    console.log('INTERNAL_MATERIAL', JSON.stringify(internal || null));
    const temporary = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'srf-live-missing-'));
    const requests = [];
    const ref = (uuid) => ({ __uuid__: uuid });
    try {
        const assets = Path.join(temporary, 'assets');
        Fs.mkdirSync(assets);
        Fs.writeFileSync(Path.join(assets, 'probe.prefab'), JSON.stringify([
            { __type__: 'cc.Node', _name: 'Root', _parent: null },
            { __type__: 'cc.Node', _name: 'Icon', _parent: { __id__: 0 } },
            { __type__: 'cc.Sprite', node: { __id__: 0 }, _spriteFrame: ref(child.uuid) },
            { __type__: 'cc.Custom', node: { __id__: 1 }, removedSubasset: ref(`${meta.uuid}@srfmissingprobe`), removedTexture: ref(missing) },
        ]));
        Fs.writeFileSync(Path.join(assets, 'probe.mtl'), JSON.stringify({
            __type__: 'cc.Material', _props: [{ mainTexture: ref(missing), keptTexture: ref(child.uuid), image: ref(meta.uuid) }],
            effectAsset: internal ? ref(internal.uuid) : null,
        }));
        const result = await Scanner.scanMissingReferences(assets, { async resolveAsset(uuid) {
            requests.push(uuid);
            const response = await call('asset_query', { action: 'getInfo', assetUuid: uuid });
            if (response.success) return response.data;
            // 已读本地 asset-tools.js：getInfo 会直接读取 assetInfo.uuid，恰好此错误证明原始返回为 null。
            if (response.error === "Cannot read property 'uuid' of null") return null;
            throw new Error(response.error || JSON.stringify(response));
        } });
        Assert.equal(result.complete, true);
        Assert.equal(result.groups.length, 2);
        Assert.equal(result.missingCount, 3);
        Assert.deepEqual(result.groups.find((group) => group.name === 'probe.prefab').issues.map((issue) => issue.nodePath), ['Root/Icon', 'Root/Icon']);
        Assert.equal(requests.filter((uuid) => uuid === missing).length, 1);
        console.log('PRODUCTION_SCANNER_LIVE_ASSETDB', JSON.stringify(result));
        console.log('VERIFIED_VALID_BASE_CHILD_INTERNAL_AND_MISSING_BASE_CHILD_WITH_NODE_PATHS');
    } finally {
        Fs.rmSync(temporary, { recursive: true, force: true });
        Assert.equal(Fs.existsSync(temporary), false);
        console.log('TEMP_FIXTURES_CLEANED_NO_PROJECT_ASSET_WRITES');
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
