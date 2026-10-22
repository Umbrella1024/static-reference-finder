'use strict';

const Fs = require('fs');
const Path = require('path');

const root = Path.resolve(__dirname, '..');
const packageJson = JSON.parse(Fs.readFileSync(Path.join(root, 'package.json'), 'utf8'));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function read(relativePath) {
  return Fs.readFileSync(Path.join(root, relativePath), 'utf8');
}

assert(packageJson.name === 'static-reference-finder', '插件名称不正确');
assert(packageJson.main === './main.js', '主进程入口不正确');
assert(packageJson.panels && packageJson.panels.results, '结果面板未声明');
assert(packageJson.contributions && packageJson.contributions.assets, '资源菜单未声明');
assert(packageJson.contributions.assets.menu.assetMenu === 'onAssetMenu', '资源菜单回调未声明');

const main = read('main.js');
const menu = read('assets-menu.js');
const panel = read('panel.js');

assert(main.includes("'scene', 'open-scene'"), '未实现打开场景');
assert(main.includes("'asset-db', 'open-asset'"), '未实现打开资源');
assert(main.includes("Editor.Selection.select('asset', uuid)"), '未实现资源管理器选中');
assert(main.includes('requestLegacyAssetDb'), '未提供旧版 AssetDB 兼容查询');
assert(main.includes('Editor.Ipc.sendToPanel'), '未提供旧版打开/面板通信兼容');
assert(menu.includes('Editor.Ipc.sendToMain'), '资源菜单未提供旧版消息兼容');
assert(panel.includes('Editor.Ipc.sendToMain'), '结果面板未提供旧版消息兼容');
assert(menu.includes("requestExtension('findReferences', assetInfo)"), '资源右键菜单未连接扫描方法');
assert(panel.includes("requestExtension('openResult', result)"), '结果项未连接打开方法');
assert(panel.includes('addBroadcastListener'), '面板未监听扫描结果');
assert(main.includes('FileSystem.readdir'), '未使用异步目录读取');
assert(main.includes('FileSystem.stat'), '未使用异步文件状态读取');
assert(main.includes('FileSystem.readFile'), '未使用异步文件内容读取');
assert(main.includes('publishScanProgress'), '未实现扫描进度广播');
assert(main.includes('append: true'), '未实现增量结果批次');

console.log('[static-reference-finder] smoke check passed');
