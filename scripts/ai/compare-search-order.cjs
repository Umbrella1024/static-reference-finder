'use strict';
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const Assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const pluginRoot = Path.resolve(__dirname, '../..');
const root = Path.resolve(pluginRoot, '../..');
const artifacts = Path.join(pluginRoot, '.ai-artifacts/static-reference-search-order-20261026');
const entry = Path.join(pluginRoot, 'main.js');
const targetFile = Path.join(root, 'assets/bundle/camp/texture/reform/zhizheng.png');
const targetMeta = JSON.parse(Fs.readFileSync(targetFile + '.meta', 'utf8'));
async function scan(sourceFile, label) {
  const module = { exports: {} };
  const paths = new Map();
  let firstResultMs = null;
  const started = Date.now();
  const editor = {
    Project: { path: root }, I18n: { getLanguage: () => 'zh', t: (key) => key }, Panel: { open() {} },
    Message: {
      async request(channel, method, arg) {
        if (method === 'query-asset-meta') return targetMeta;
        if (method === 'query-uuid') {
          try { const meta = JSON.parse(await Fs.promises.readFile(arg + '.meta', 'utf8')); paths.set(meta.uuid, arg); return meta.uuid; }
          catch { return ''; }
        }
        if (method === 'query-url') return 'db://assets/' + Path.relative(Path.join(root,'assets'), paths.get(arg)).replace(/\\/g, '/');
        throw new Error('Unexpected request: ' + method);
      },
      broadcast(name, payload) {
        if (firstResultMs === null && payload.results.length) firstResultMs = Date.now() - started;
      },
    },
  };
  Vm.runInNewContext(Fs.readFileSync(sourceFile, 'utf8'), {
    module, exports: module.exports, require: createRequire(entry), Editor: editor, console, setImmediate, setTimeout, Buffer,
  });
  const result = await module.exports.methods.findReferences({ uuid: targetMeta.uuid, file: targetFile, url:'db://assets/bundle/camp/texture/reform/zhizheng.png' });
  Assert.equal(result.ok, true, result.error);
  const summary = { label, scanned: result.scanned, found: result.found, firstResultMs, durationMs: result.durationMs, warnings: Array.from(result.warnings) };
  console.log(JSON.stringify(summary));
  return { summary, paths: Array.from(result.results, (item) => ({ path:item.path, nodePaths:item.nodePaths ? Array.from(item.nodePaths) : undefined })) };
}
(async () => {
  const before = await scan(Path.join(artifacts, 'main.before.js'), 'before');
  const after = await scan(entry, 'after');
  Assert.deepEqual(after.paths, before.paths);
  Assert.equal(after.summary.scanned, before.summary.scanned);
  console.log('REAL_PROJECT_MATCH: identical resource counts, reference paths and node paths');
  Fs.writeFileSync(Path.join(artifacts, 'comparison.json'), JSON.stringify({ target:targetFile, before:before.summary, after:after.summary, equivalent:true },null,2));
})().catch((error) => { console.error(error); process.exitCode=1; });

