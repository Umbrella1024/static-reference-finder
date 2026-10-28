'use strict';
const Http = require('http');
const Fs = require('fs');
const Path = require('path');
const Assert = require('assert/strict');
const Mover = require('../../resource-mover');
process.chdir(Path.resolve(__dirname, '../../../..'));
let sequence = 0;
function rpc(method, params) {
    return new Promise((resolve, reject) => {
        const request = Http.request('http://127.0.0.1:3000/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, timeout: 20000 }, (response) => {
            let body = '';
            response.on('data', (chunk) => { body += chunk; });
            response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
        });
        request.on('timeout', () => request.destroy(new Error(`MCP timeout: ${method}`)));
        request.on('error', reject);
        request.end(JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }));
    });
}
async function call(name, args) {
    const response = await rpc('tools/call', { name, arguments: args });
    const content = response.result && response.result.content.find((item) => item.type === 'text');
    if (!content) throw new Error(JSON.stringify(response));
    return JSON.parse(content.text);
}
const prefix = '__srf_module_probe_20261028';
const names = [`${prefix}_a.json`, `${prefix}_b.json`];
const target = 'assets/bundle/common/texture/icon';
const candidates = names.map((name) => `assets/${name}`).concat(names.map((name) => `${target}/${name}`), `${target}/${prefix}_a_1.json`);
async function query(identifier) {
    const result = await call('asset_query', { action: 'getInfo', [identifier.startsWith('db://') ? 'assetPath' : 'assetUuid']: identifier });
    if (!result.success || !result.data || !result.data.uuid) throw new Error(JSON.stringify(result));
    const info = result.data;
    return Object.assign({}, info, {
        url: `db://${Path.relative(process.cwd(), info.file).split(Path.sep).join('/')}`,
        isDirectory: Fs.statSync(info.file).isDirectory(), readonly: false,
    });
}
async function create(name) {
    await call('asset_operations', { action: 'create', sourcePath: `db://assets/${name}`, targetPath: '{"srfModuleProbe":true}' });
    return query(`db://assets/${name}`);
}
(async () => {
    const initialized = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'srf-module-probe', version: '1' } });
    const listed = await rpc('tools/list', {});
    const editorInfo = await call('debug_system', { action: 'getEditorInfo' });
    Assert.ok(initialized.result.protocolVersion && listed.result.tools.length);
    Assert.equal(Fs.realpathSync(editorInfo.data.projectPath), Fs.realpathSync(process.cwd()));
    Assert.ok(Fs.statSync(target).isDirectory());
    candidates.forEach((file) => { Assert.equal(Fs.existsSync(file), false); Assert.equal(Fs.existsSync(`${file}.meta`), false); });
    console.log('VERIFIED_PROJECT', editorInfo.data.projectPath);
    const progress = [];
    const editor = {
        Project: { path: process.cwd() },
        I18n: { getLanguage: () => 'zh', t: (key) => key },
        Dialog: { select: async () => ({ canceled: false, filePaths: [Path.resolve(target)] }) },
        Message: { async request(channel, method, ...args) {
            Assert.equal(channel, 'asset-db');
            if (method === 'query-asset-info') return query(args[0]);
            Assert.equal(method, 'move-asset');
            Assert.equal(args[2].overwrite, false);
            Assert.equal(args[2].rename, false);
            const response = await call('asset_operations', { action: 'move', sourceUuid: args[0], targetPath: args[1] });
            console.log('REAL_MOVE_REPLY', JSON.stringify(response));
            return response.success;
        } },
    };
    try {
        const files = [await create(names[0]), await create(names[1])];
        const first = await Mover.moveAssets(editor, files, { showResult: false, onProgress: (value) => progress.push(value) });
        Assert.equal(first.ok, true);
        Assert.equal(first.results.length, 2);
        for (const result of first.results) {
            Assert.equal((await query(result.uuid)).url, result.to);
            Assert.equal(JSON.parse(Fs.readFileSync(`${(await query(result.uuid)).file}.meta`, 'utf8')).uuid, result.uuid);
            Assert.equal(Fs.existsSync(result.from.replace('db://', '')), false);
        }
        console.log('PRODUCTION_MODULE_BATCH', JSON.stringify(first));
        const another = await create(names[0]);
        const next = await Mover.moveAssets(editor, [another], { showResult: false });
        Assert.equal(next.ok, true);
        Assert.equal(next.results[0].to, `db://${target}/${prefix}_a_1.json`);
        Assert.equal((await query(another.uuid)).url, next.results[0].to);
        console.log('PRODUCTION_MODULE_NEXT_INVOCATION', JSON.stringify(next));
        Assert.ok(progress.some((value) => value.phase === 'moving' && value.index === 2 && value.total === 2));
        console.log('VERIFIED_BATCH_NEXT_INVOCATION_COLLISION_UUID_PROGRESS');
    } finally {
        for (const file of candidates) {
            if (Fs.existsSync(file)) {
                await call('asset_manage', { action: 'delete', assetPath: `db://${file}` });
                console.log('CLEANED', file);
            }
            Assert.equal(Fs.existsSync(file), false);
            Assert.equal(Fs.existsSync(`${file}.meta`), false);
        }
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
