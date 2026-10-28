'use strict';

const Fs = require('fs');
const FileSystem = Fs.promises || {
  readdir(filePath, options) {
    return new Promise((resolve, reject) => {
      Fs.readdir(filePath, options, (error, entries) => (error ? reject(error) : resolve(entries)));
    });
  },
  stat(filePath) {
    return new Promise((resolve, reject) => {
      Fs.stat(filePath, (error, result) => (error ? reject(error) : resolve(result)));
    });
  },
  realpath(filePath) {
    return new Promise((resolve, reject) => {
      Fs.realpath(filePath, (error, result) => (error ? reject(error) : resolve(result)));
    });
  },
  readFile(filePath, encoding) {
    return new Promise((resolve, reject) => {
      Fs.readFile(filePath, encoding, (error, result) => (error ? reject(error) : resolve(result)));
    });
  },
};
const Path = require('path');
// Creator 重载入口时，确保本插件的子模块也使用磁盘上的最新实现。
if (require.cache && typeof require.resolve === 'function') {
  ['./resource-mover', './duplicate-scanner', './missing-scanner', './localization', './i18n/zh', './i18n/en', './package.json'].forEach((name) => {
    delete require.cache[require.resolve(name)];
  });
}
const DuplicateScanner = require('./duplicate-scanner');
const ResourceMover = require('./resource-mover');
const MissingScanner = require('./missing-scanner');
const t = require('./localization').createTranslator(typeof Editor === 'undefined' ? null : Editor);

const EXTENSION_NAME = 'static-reference-finder';
const PANEL_NAME = `${EXTENSION_NAME}.results`;
const RESULTS_BROADCAST = `${EXTENSION_NAME}:results`;
const DUPLICATE_PANEL_NAME = `${EXTENSION_NAME}.duplicates`;
const DUPLICATE_BROADCAST = `${EXTENSION_NAME}:duplicates`;
const ASSET_DB_ROOT_URL = 'db://assets';
const RESULT_BATCH_SIZE = 10;
const PROGRESS_FILE_INTERVAL = 100;
const NODE_PATH_RESOURCE_EXTENSIONS = new Set(['.prefab', '.scene', '.fire']);

let activeScanId = 0;

let latestTarget = null;
let latestResults = createEmptyResults();
let duplicateScanId = 0;
let latestDuplicateResults = null;
let moveTaskId = Date.now();
let moveRunning = false;
let latestMoveResults = null;
let missingScanId = Date.now();
let latestMissingResults = null;

/**
 * 静态引用查找器主进程。
 *
 * 只读扫描所有类型的资源、Meta userData 和 Creator 导入依赖记录。
 * Meta 中的 UUID 声明不是引用；二进制/路径依赖由导入记录补全。
 */
exports.methods = {
  async findMissingReferences() {
    return findMissingReferences();
  },
  async getLatestMissingResults() {
    return latestMissingResults || findMissingReferences();
  },
  async moveAssetsToFolder(assets) {
    const open = () => {
      if (!Editor.Panel || typeof Editor.Panel.open !== 'function') return;
      Promise.resolve().then(() => Editor.Panel.open(`${EXTENSION_NAME}.moves`)).catch((error) => {
        console.error(`[${EXTENSION_NAME}] ${t('move_failed')}`, error);
        if (Editor.Dialog && typeof Editor.Dialog.error === 'function') {
          return Editor.Dialog.error(t('move_failed'), { title: t('title'), detail: error.message || String(error), buttons: [t('confirm')] });
        }
      }).catch((error) => console.error(`[${EXTENSION_NAME}]`, error));
    };
    if (moveRunning) {
      open();
      return { accepted: false, busy: true, taskId: moveTaskId };
    }
    let inputs = Array.isArray(assets) ? assets.slice() : [];
    if (inputs.length === 1 && Editor.Selection && typeof Editor.Selection.getSelected === 'function') {
      const selected = Editor.Selection.getSelected('asset');
      if (Array.isArray(selected) && selected.includes(inputs[0].uuid)) inputs = selected.map((uuid) => ({ uuid }));
    }
    const taskId = ++moveTaskId;
    let revision = 0;
    moveRunning = true;
    const publish = (payload) => {
      latestMoveResults = Object.assign({}, latestMoveResults, payload, { taskId, revision: ++revision });
      if (Editor.Message && typeof Editor.Message.broadcast === 'function') {
        Editor.Message.broadcast(`${EXTENSION_NAME}:moves`, latestMoveResults);
      }
    };
    publish({ running: true, phase: 'choosing', total: inputs.length, index: 0, current: '', results: [], report: null, error: '' });
    // 菜单消息立即应答；任务结果由独立窗口读取和订阅，不依赖长时间的 IPC 回调。
    ResourceMover.moveAssets(Editor, inputs, { showResult: false, onProgress: publish }).then((result) => {
      publish(Object.assign({}, result, { running: false, phase: result.canceled ? 'canceled' : 'completed' }));
      if (!result.canceled) open();
    }).catch((error) => {
      publish({ running: false, phase: 'completed', error: error.message || String(error) });
      open();
    }).finally(() => { moveRunning = false; });
    open();
    return { accepted: true, count: inputs.length, taskId };
  },
  async getLatestMoveResults() {
    return latestMoveResults;
  },
  async findDuplicateResources() {
    return findDuplicateResources();
  },
  async getLatestDuplicateResults() {
    return latestDuplicateResults || findDuplicateResources();
  },
  async findReferences(assetInfo) {
    return findReferences(assetInfo);
  },


  async findReferencesFromSelection() {
    return findReferencesFromSelection();
  },
  async getLatestResults() {
    if (!latestTarget && latestResults.errorKey === 'not_scanned') {
      return findReferencesFromSelection();
    }
    broadcastResults(latestResults);
    return latestResults;
  },
  async rescanLatest() {
    if (latestTarget) {
      return findReferences(latestTarget);
    }
    return findReferencesFromSelection();
  },

  async openResult(result) {
    return openResult(result);
  },
};

exports.load = function load() {
  console.log(`[${EXTENSION_NAME}] loaded v${require('./package.json').version}`);
};

exports.unload = function unload() {
  missingScanId += 1;
  latestMissingResults = null;
  duplicateScanId += 1;
  latestDuplicateResults = null;
  activeScanId += 1;
  latestTarget = null;
  latestResults = createEmptyResults();
};

function findMissingReferences() {
  const scanId = ++missingScanId;
  let revision = 0;
  latestMissingResults = {
    scanId, revision: 0, scanning: true, ok: false, phase: 'scanning', groups: [],
    scanned: 0, checked: 0, missingCount: 0, skipped: 0, warnings: [], current: '', error: '',
  };
  const publish = (payload) => {
    if (scanId !== missingScanId) return;
    latestMissingResults = Object.assign({}, latestMissingResults, payload, { scanId, revision: ++revision });
    if (Editor.Message && typeof Editor.Message.broadcast === 'function') {
      Editor.Message.broadcast(`${EXTENSION_NAME}:missing`, latestMissingResults);
    }
  };
  publish({});
  // 长扫描通过快照/广播传递进度，菜单 IPC 立即返回，避免整批检查等待消息超时。
  Promise.resolve().then(async () => {
    await Editor.Panel.open(`${EXTENSION_NAME}.missing`);
    if (scanId !== missingScanId) return;
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(t('missing_not_ready'))), 5000);
      requestEditor('asset-db', 'query-ready').then(resolve, reject).finally(() => clearTimeout(timer));
    });
    if (scanId !== missingScanId) return;
    if (ready !== true) throw new Error(t('missing_not_ready'));
    const result = await MissingScanner.scanMissingReferences(Path.join(Editor.Project.path, 'assets'), {
      t, isCurrent: () => scanId === missingScanId,
      resolveAsset: (uuid) => requestEditor('asset-db', 'query-asset-info', uuid),
      onProgress: (payload) => publish(Object.assign({}, payload, { scanning: true })),
    });
    if (result) publish(Object.assign({}, result, { scanning: false, ok: true }));
  }).catch((error) => publish({ scanning: false, ok: false, error: error.message || String(error) }));
  return latestMissingResults;
}

async function findDuplicateResources() {
  const scanId = ++duplicateScanId;
  latestDuplicateResults = {
    scanId, ok: false, scanning: true, phase: 'collecting', groups: [],
    scanned: 0, hashed: 0, processed: 0, duplicateFiles: 0, reclaimableBytes: 0,
    skipped: 0, warnings: [], error: '', durationMs: 0,
  };
  function publish(payload) {
    if (scanId !== duplicateScanId) return;
    latestDuplicateResults = Object.assign({}, latestDuplicateResults, payload, { scanId });
    if (Editor.Message && typeof Editor.Message.broadcast === 'function') {
      Editor.Message.broadcast(DUPLICATE_BROADCAST, latestDuplicateResults);
    } else if (Editor.Ipc && typeof Editor.Ipc.sendToPanel === 'function') {
      Editor.Ipc.sendToPanel(DUPLICATE_PANEL_NAME, 'set-results', latestDuplicateResults);
    }
  }
  try {
    if (Editor.Panel && typeof Editor.Panel.open === 'function') Editor.Panel.open(DUPLICATE_PANEL_NAME);
    publish({});
    const result = await DuplicateScanner.scanDuplicates(Path.join(Editor.Project.path, 'assets'), {
      isCurrent: () => scanId === duplicateScanId,
      onProgress: (payload) => publish(Object.assign({}, payload, { scanning: true, ok: false })),
    });
    if (result) publish(Object.assign({}, result, { scanning: false, ok: true }));
  } catch (error) {
    publish({ scanning: false, ok: false, error: error.message || String(error) });
  }
  return latestDuplicateResults;
}

async function findReferences(assetInfo) {
  const scanId = activeScanId + 1;
  activeScanId = scanId;
  latestResults = createLoadingResults(assetInfo, scanId);
  openResultsPanel();
  broadcastResults(latestResults);

  try {
    const target = await normalizeTarget(assetInfo);
    if (!isCurrentScan(scanId)) {
      return latestResults;
    }
    latestTarget = target;
    const result = await scanProject(target, scanId);
    if (isCurrentScan(scanId) && result) {
      latestResults = result;
    }
  } catch (error) {
    if (isCurrentScan(scanId)) {
      latestResults = createErrorResults(assetInfo, error);
    }
  }

  if (isCurrentScan(scanId)) {
    broadcastResults(latestResults);
  }
  return latestResults;
}

async function findReferencesFromSelection() {
  try {
    const assetInfo = await getSelectedAssetInfo();
    return findReferences(assetInfo);
  } catch (error) {
    latestResults = createErrorResults(null, error);
    openResultsPanel();
    broadcastResults(latestResults);
    return latestResults;
  }
}

async function normalizeTarget(assetInfo) {
  const input = assetInfo && assetInfo.asset ? assetInfo.asset : assetInfo || {};
  let uuid = stringValue(input.uuid);
  const file = stringValue(input.file);
  const url = stringValue(input.url) || stringValue(input.path);

  if (!uuid && file) {
    uuid = stringValue(await requestEditor('asset-db', 'query-uuid', file));
  }
  if (!uuid && url) {
    uuid = stringValue(await requestEditor('asset-db', 'query-uuid', url));
  }
  if (!uuid) {
    throw new Error(t('asset_uuid_missing'));
  }

  let absolutePath = file;
  if (!absolutePath) {
    absolutePath = stringValue(await requestEditor('asset-db', 'query-path', uuid));
  }

  let assetUrl = stringValue(input.url);
  if (!assetUrl) {
    assetUrl = stringValue(await requestEditor('asset-db', 'query-url', uuid));
  }

  const tokens = await collectReferenceTokens(input, uuid);
  return {
    uuid,
    url: assetUrl || buildAssetUrl(absolutePath),
    file: absolutePath,
    name: stringValue(input.displayName) || stringValue(input.name) || getFileName(absolutePath, uuid),
    tokens,
  };
}

async function collectReferenceTokens(assetInfo, uuid) {
  const tokenMap = new Map();
  addToken(tokenMap, uuid, uuid.indexOf('@') < 0);
  collectAssetInfoTokens(assetInfo, tokenMap);

  const baseUuid = uuid.split('@')[0];
  if (baseUuid === uuid) {
    const meta = await requestEditor('asset-db', 'query-asset-meta', uuid);
    collectMetaSubAssetTokens(meta, tokenMap);
  }

  const uuidUtils = Editor.Utils && Editor.Utils.UUID;
  if (uuidUtils && typeof uuidUtils.compressUUID === 'function') {
    Array.from(tokenMap.entries()).forEach(([token, allowSuffix]) => {
      const parts = token.split('@');
      if (/^[0-9a-f-]{36}$/i.test(parts[0])) {
        [true, false].forEach((min) => {
          const compressed = uuidUtils.compressUUID(parts[0], min);
          addToken(tokenMap, compressed + (parts[1] ? `@${parts[1]}` : ''), allowSuffix);
        });
      }
    });
  }

  return Array.from(tokenMap.entries());
}

function collectAssetInfoTokens(assetInfo, tokenMap) {
  if (!assetInfo || typeof assetInfo !== 'object') {
    return;
  }

  addToken(tokenMap, assetInfo.uuid, false);
  const subAssets = assetInfo.subAssets;
  if (!subAssets || typeof subAssets !== 'object') {
    return;
  }

  Object.keys(subAssets).forEach((key) => {
    const subAsset = subAssets[key];
    if (subAsset && typeof subAsset === 'object') {
      addToken(tokenMap, subAsset.uuid, false);
      collectAssetInfoTokens(subAsset, tokenMap);
    }
  });
}

function collectMetaSubAssetTokens(meta, tokenMap) {
  if (!meta || typeof meta !== 'object') {
    return;
  }

  const subMetas = meta.subMetas;
  if (!subMetas || typeof subMetas !== 'object') {
    return;
  }

  Object.keys(subMetas).forEach((key) => {
    const subMeta = subMetas[key];
    if (!subMeta || typeof subMeta !== 'object') {
      return;
    }
    addToken(tokenMap, subMeta.uuid, false);
    collectMetaSubAssetTokens(subMeta, tokenMap);
  });
}

function addToken(tokenMap, token, allowSubAssetSuffix) {
  if (typeof token !== 'string' || token.length === 0) {
    return;
  }

  const existing = tokenMap.get(token);
  tokenMap.set(token, Boolean(existing) || allowSubAssetSuffix);
}

async function scanProject(target, scanId) {
  const assetsRoot = Path.join(Editor.Project.path, 'assets');
  try {
    await FileSystem.stat(assetsRoot);
  } catch (error) {
    throw new Error(t('assets_missing', { path: assetsRoot }));
  }

  const startedAt = Date.now();
  publishScanProgress(scanId, target, startedAt, 'collecting', 0, 0, [], []);
  const results = [];
  const dependencies = await collectImportedReferences(target, assetsRoot);
  const traversal = {
    assetsRoot,
    scanId,
    directories: new Map(),
    priorities: new Map(),
    scannedDirectories: new Set(),
  };
  let scanned = 0;
  let targetPath = target.file;
  let pendingResults = [];
  let lastPublished = -1;
  function flushProgress(total = 0) {
    if (scanned === lastPublished) {
      return;
    }
    publishScanProgress(scanId, target, startedAt, 'scanning', scanned, total, results, pendingResults);
    pendingResults = [];
    lastPublished = scanned;
  }
  flushProgress();

  async function scanFile(file) {
    if (!isCurrentScan(scanId)) {
      return;
    }
    if (scanned % RESULT_BATCH_SIZE === 0) {
      await yieldToEventLoop();
    }
    if (!isCurrentScan(scanId)) {
      return;
    }

    if (Path.relative(file, targetPath) !== '') {
      const imported = dependencies.files.has(Path.resolve(file));
      const needsNodePaths = isNodePathResource(file);
      const content = imported && !needsNodePaths ? '' : await readTextFile(file);
      const matched = imported || containsReference(content, target.tokens) || await metaContainsReference(file, target.tokens);
      if (matched) {
        const nodePaths = needsNodePaths ? findNodePaths(content, target.tokens) : [];
        const result = await createResult(file, nodePaths);
        if (result) {
          results.push(result);
          pendingResults.push(result);
        }
      }
    }

    scanned += 1;
    if (
      pendingResults.length >= RESULT_BATCH_SIZE ||
      scanned % PROGRESS_FILE_INTERVAL === 0
    ) {
      flushProgress();
    }
  }
  function flushDirectory() {
    if (pendingResults.length > 0) {
      flushProgress();
    }
  }

  // 先沿目标目录逐级向外扩展；其他 bundle 留到优先级阶段。
  const localDirectories = [];
  if (target.file && isWithinDirectory(assetsRoot, target.file)) {
    let directory;
    try {
      const realRoot = await FileSystem.realpath(assetsRoot);
      const realDirectory = await FileSystem.realpath(Path.dirname(target.file));
      // 保留项目根路径形式（包括 Windows 短路径），仅规范化目录的相对路径。
      directory = Path.join(assetsRoot, Path.relative(realRoot, realDirectory));
      targetPath = Path.join(directory, Path.basename(target.file));
    } catch (error) {
      // 目标目录已移动或删除时，仍继续全项目查找。
      directory = '';
    }
    while (directory && isWithinDirectory(assetsRoot, directory)) {
      localDirectories.push(directory);
      if (await getBundlePriority(directory, traversal) !== null || directory === assetsRoot) {
        break;
      }
      directory = Path.dirname(directory);
    }
  }
  const localRoot = localDirectories[localDirectories.length - 1];
  for (const directory of localDirectories) {
    if (!await collectResourceFiles(directory, traversal, scanFile, flushDirectory, localRoot)) {
      return null;
    }
  }

  const bundles = [];
  await collectBundleRoots(assetsRoot, traversal, bundles);
  bundles.sort((left, right) => right.priority - left.priority || left.path.localeCompare(right.path));
  for (const bundle of bundles) {
    if (!await collectResourceFiles(bundle.path, traversal, scanFile, flushDirectory, bundle.path)) {
      return null;
    }
  }
  if (!await collectResourceFiles(assetsRoot, traversal, scanFile, flushDirectory)) {
    return null;
  }
  if (!isCurrentScan(scanId)) {
    return null;
  }
  flushProgress(scanned);
  results.sort((left, right) => left.path.localeCompare(right.path));
  return {
    ok: true,
    scanning: false,
    scanId,
    target: withoutInternalFields(target),
    results,
    scanned,
    found: results.length,
    durationMs: Date.now() - startedAt,
    error: '',
    warnings: dependencies.warnings,
  };
}

function isWithinDirectory(root, file) {
  const relative = Path.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${Path.sep}`) && !Path.isAbsolute(relative);
}

async function getBundlePriority(directory, traversal) {
  if (traversal.priorities.has(directory)) {
    return traversal.priorities.get(directory);
  }
  let priority = null;
  if (directory === Path.join(traversal.assetsRoot, 'resources')) {
    priority = 8;
  } else if (directory !== traversal.assetsRoot) {
    try {
      const meta = JSON.parse(await FileSystem.readFile(`${directory}.meta`, 'utf8'));
      const data = meta.userData;
      if (data && data.isBundle) {
        priority = Number.isFinite(data.priority) ? data.priority : 0;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`[${EXTENSION_NAME}] ${t('read_meta_failed', { path: `${directory}.meta` })}`, error);
      }
    }
  }
  traversal.priorities.set(directory, priority);
  return priority;
}

async function readResourceDirectory(directory, traversal) {
  if (traversal.directories.has(directory)) {
    return traversal.directories.get(directory);
  }
  const entries = [];
  try {
    const children = await FileSystem.readdir(directory, { withFileTypes: true });
    for (const child of children) {
      let isDirectory = child.isDirectory();
      if (child.isSymbolicLink()) {
        try {
          isDirectory = (await FileSystem.stat(Path.join(directory, child.name))).isDirectory();
        } catch (error) {
          console.warn(`[${EXTENSION_NAME}] ${t('stat_failed', { path: Path.join(directory, child.name) })}`, error);
          continue;
        }
      }
      if (isDirectory && (child.name === '.git' || child.name === 'library' || child.name === 'temp')) {
        continue;
      }
      if (isDirectory || Path.extname(child.name).toLowerCase() !== '.meta') {
        entries.push({ name: child.name, isDirectory });
      }
    }
    entries.sort((left, right) => Number(left.isDirectory) - Number(right.isDirectory) || left.name.localeCompare(right.name));
  } catch (error) {
    console.warn(`[${EXTENSION_NAME}] ${t('read_directory_failed', { path: directory })}`, error);
  }
  traversal.directories.set(directory, entries);
  return entries;
}

async function collectBundleRoots(directory, traversal, output) {
  if (!isCurrentScan(traversal.scanId)) {
    return;
  }
  await yieldToEventLoop();
  const priority = await getBundlePriority(directory, traversal);
  if (priority !== null) {
    output.push({ path: directory, priority });
  }
  const entries = await readResourceDirectory(directory, traversal);
  for (const entry of entries) {
    if (!isCurrentScan(traversal.scanId)) {
      return;
    }
    if (entry.isDirectory) {
      await collectBundleRoots(Path.join(directory, entry.name), traversal, output);
    }
  }
}

async function collectResourceFiles(currentPath, traversal, onFile, onDirectoryComplete, bundleRoot) {
  if (!isCurrentScan(traversal.scanId)) {
    return false;
  }
  if (traversal.scannedDirectories.has(currentPath)) {
    return true;
  }
  if (currentPath !== bundleRoot && await getBundlePriority(currentPath, traversal) !== null) {
    return true;
  }
  traversal.scannedDirectories.add(currentPath);
  const entries = await readResourceDirectory(currentPath, traversal);

  for (const entry of entries) {
    if (!isCurrentScan(traversal.scanId)) {
      return false;
    }
    const fullPath = Path.join(currentPath, entry.name);
    if (entry.isDirectory) {
      onDirectoryComplete();
      const nestedCompleted = await collectResourceFiles(
        fullPath,
        traversal,
        onFile,
        onDirectoryComplete,
        bundleRoot,
      );
      if (!nestedCompleted) {
        return false;
      }
    } else {
      await onFile(fullPath);
    }
  }
  onDirectoryComplete();
  return isCurrentScan(traversal.scanId);
}

async function readTextFile(file) {
  return new Promise((resolve) => {
    const chunks = [];
    const stream = Fs.createReadStream(file);
    stream.on('data', (chunk) => {
      if (chunk.includes(0)) {
        stream.destroy();
        resolve('');
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', (error) => {
      console.warn(`[${EXTENSION_NAME}] ${t('read_asset_failed', { path: file })}`, error);
      resolve('');
    });
  });
}

async function metaContainsReference(file, tokens) {
  let meta;
  try {
    meta = JSON.parse(await FileSystem.readFile(`${file}.meta`, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`[${EXTENSION_NAME}] ${t('read_meta_failed', { path: `${file}.meta` })}`, error);
    }
    return false;
  }
  function visit(entry) {
    if (!entry || typeof entry !== 'object') {
      return false;
    }
    if (entry.userData && containsReference(JSON.stringify(entry.userData), tokens)) {
      return true;
    }
    return Object.values(entry.subMetas || {}).some(visit);
  }
  return visit(meta);
}

async function collectImportedReferences(target, assetsRoot) {
  const files = new Set();
  const warnings = [];
  let graph;
  try {
    const cache = Path.join(Editor.Project.path, 'library', '.assets-dependency.json');
    graph = JSON.parse(await FileSystem.readFile(cache, 'utf8'));
  } catch (error) {
    warnings.push(t('import_cache_unavailable'));
    return { files, warnings };
  }
  const isWholeAsset = target.uuid.indexOf('@') < 0;
  ['uuid', 'path', 'url'].forEach((kind) => {
    const entries = graph[kind] || {};
    Object.keys(entries).forEach((owner) => {
      const dependencies = entries[owner];
      if (!Array.isArray(dependencies)) {
        return;
      }
      const matched = dependencies.some((dependency) => {
        if (typeof dependency !== 'string') {
          return false;
        }
        if (kind === 'uuid') {
          return matchesReferenceToken(dependency, target.tokens);
        }
        if (kind === 'path') {
          return isWholeAsset && Path.resolve(dependency) === Path.resolve(target.file);
        }
        return dependency === target.url || isWholeAsset && dependency.startsWith(`${target.url}/`);
      });
      if (matched) {
        const file = Path.resolve(owner.split('@')[0]);
        const relative = Path.relative(assetsRoot, file);
        if (relative && relative !== '..' && !relative.startsWith(`..${Path.sep}`) && !Path.isAbsolute(relative)) {
          files.add(file);
        }
      }
    });
  });
  return { files, warnings };
}

function matchesReferenceToken(value, tokens) {
  return tokens.some(([token, allowSuffix]) => value === token || allowSuffix && value.startsWith(`${token}@`));
}

function publishScanProgress(scanId, target, startedAt, phase, scanned, total, allResults, batch) {
  if (!isCurrentScan(scanId)) {
    return;
  }

  const snapshot = {
    ok: false,
    scanning: true,
    scanId,
    phase,
    target: withoutInternalFields(target),
    results: allResults.slice(),
    scanned,
    total,
    found: allResults.length,
    durationMs: Date.now() - startedAt,
    error: '',
  };
  latestResults = snapshot;
  broadcastResults(Object.assign({}, snapshot, {
    results: batch.slice(),
    append: true,
  }));
}

function isCurrentScan(scanId) {
  return scanId === activeScanId;
}

function yieldToEventLoop() {
  return new Promise((resolve) => {
    if (typeof setImmediate === 'function') {
      setImmediate(resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function containsReference(content, tokens) {
  return tokens.some(([token, allowSubAssetSuffix]) => {
    const escapedToken = escapeRegExp(token);
    const suffix = allowSubAssetSuffix ? '(?:@[^"\\s]+)?' : '';
    const pattern = new RegExp(`"${escapedToken}${suffix}"`);
    return pattern.test(content);
  });
}

async function createResult(file, nodePaths = []) {
  const uuid = stringValue(await requestEditor('asset-db', 'query-uuid', file));
  if (!uuid) {
    return null;
  }

  const url = stringValue(await requestEditor('asset-db', 'query-url', uuid));
  const result = {
    uuid,
    url: url || buildAssetUrl(file),
    file,
    path: toProjectAssetPath(file),
    name: Path.basename(file),
    kind: getResourceKind(file),
  };
  if (nodePaths.length > 0) {
    result.nodePaths = nodePaths;
  }
  return result;
}

function isNodePathResource(file) {
  return NODE_PATH_RESOURCE_EXTENSIONS.has(Path.extname(file).toLowerCase());
}

function findNodePaths(content, tokens) {
  let serialized;
  try {
    serialized = JSON.parse(content);
  } catch (error) {
    return [];
  }
  if (!Array.isArray(serialized)) {
    return [];
  }

  const nodes = new Map();
  serialized.forEach((entry, index) => {
    if (isSerializedNode(entry)) {
      nodes.set(index, {
        name: stringValue(entry._name),
        parentId: getSerializedId(entry._parent),
      });
    }
  });
  if (nodes.size === 0) {
    return [];
  }

  const owners = new Map();
  serialized.forEach((entry, index) => {
    const nodeId = getSerializedId(entry && entry.node);
    if (nodeId === null || !nodes.has(nodeId)) {
      return;
    }
    owners.set(index, nodeId);
    collectReferencedEntryOwners(entry, nodeId, owners, index, serialized, new Set());
  });

  const paths = new Set();
  serialized.forEach((entry, index) => {
    if (isSerializedNode(entry)) {
      return;
    }
    const nodeId = owners.get(index);
    const node = nodeId === undefined ? null : nodes.get(nodeId);
    if (
      !node ||
      node.parentId === null ||
      !entryContainsReference(index, serialized, tokens, new Set())
    ) {
      return;
    }
    const nodePath = buildNodePath(nodeId, nodes);
    if (nodePath) {
      paths.add(nodePath);
    }
  });
  return Array.from(paths).sort();
}

function isSerializedNode(entry) {
  return Boolean(entry && typeof entry === 'object' && (
    entry.__type__ === 'cc_Node' || entry.__type__ === 'cc.Node'
  ));
}

function isSerializedComponent(entry) {
  return Boolean(entry && typeof entry === 'object' && getSerializedId(entry.node) !== null);
}

function getSerializedId(value) {
  return value && typeof value === 'object' && Number.isInteger(value.__id__) ? value.__id__ : null;
}

function collectReferencedEntryOwners(entry, nodeId, owners, ownerIndex, serialized, visited) {
  if (!entry || typeof entry !== 'object' || visited.has(entry)) {
    return;
  }
  visited.add(entry);
  Object.keys(entry).forEach((key) => {
    if (key === 'node') {
      return;
    }
    const value = entry[key];
    const referencedId = getSerializedId(value);
    if (referencedId !== null && referencedId !== ownerIndex) {
      const referencedEntry = serialized[referencedId];
      if (isSerializedNode(referencedEntry) || isSerializedComponent(referencedEntry)) {
        return;
      }
      if (!owners.has(referencedId)) {
        owners.set(referencedId, nodeId);
      }
      collectReferencedEntryOwners(referencedEntry, nodeId, owners, ownerIndex, serialized, visited);
      return;
    }
    collectReferencedEntryOwners(value, nodeId, owners, ownerIndex, serialized, visited);
  });
}

function entryContainsReference(index, serialized, tokens, visited) {
  if (visited.has(index)) {
    return false;
  }
  visited.add(index);
  const entry = serialized[index];
  if (!entry || typeof entry !== 'object') {
    return false;
  }
  if (containsReference(JSON.stringify(entry), tokens)) {
    return true;
  }
  let found = false;
  visitSerializedReferences(entry, (referencedId) => {
    if (!found && referencedId !== index) {
      const referencedEntry = serialized[referencedId];
      if (!isSerializedNode(referencedEntry) && !isSerializedComponent(referencedEntry)) {
        found = entryContainsReference(referencedId, serialized, tokens, visited);
      }
    }
  });
  return found;
}

function visitSerializedReferences(value, callback) {
  if (!value || typeof value !== 'object') {
    return;
  }
  const referencedId = getSerializedId(value);
  if (referencedId !== null) {
    callback(referencedId);
    return;
  }
  Object.keys(value).forEach((childKey) => {
    if (childKey !== 'node') {
      visitSerializedReferences(value[childKey], callback, childKey);
    }
  });
}

function buildNodePath(nodeId, nodes) {
  const names = [];
  const visited = new Set();
  let currentId = nodeId;
  while (nodes.has(currentId) && !visited.has(currentId)) {
    visited.add(currentId);
    const node = nodes.get(currentId);
    if (!node.name) {
      return '';
    }
    names.unshift(node.name);
    currentId = node.parentId;
  }
  return names.join('/');
}

function getResourceKind(file) {
  const extension = Path.extname(file).toLowerCase();
  const kinds = {
    '.prefab': 'kind_prefab', '.scene': 'kind_scene', '.fire': 'kind_scene',
    '.mtl': 'kind_material', '.effect': 'kind_effect', '.chunk': 'kind_shader',
    '.anim': 'kind_animation', '.pac': 'kind_atlas', '.plist': 'kind_atlas', '.atlas': 'kind_atlas',
    '.fbx': 'kind_model', '.gltf': 'kind_model', '.glb': 'kind_model', '.obj': 'kind_model',
    '.skel': 'kind_skeleton', '.ts': 'kind_script', '.js': 'kind_script',
  };
  return kinds[extension] ? t(kinds[extension]) : extension === '.json' ? 'JSON' : extension || t('resource');
}

async function openResult(result) {
  if (!result || !result.file && !result.uuid && !result.url) {
    throw new Error(t('invalid_result'));
  }

  const file = stringValue(result.file);
  const uuid = stringValue(result.uuid) || stringValue(await requestEditor('asset-db', 'query-uuid', file));
  if (!uuid) {
    throw new Error(t('result_uuid_missing'));
  }

  const extension = Path.extname(file || stringValue(result.url)).toLowerCase();
  if (extension === '.scene') {
    await requestEditor('scene', 'open-scene', uuid);
  } else {
    await requestEditor('asset-db', 'open-asset', uuid);
  }

  selectAsset(uuid);
  return { ok: true, uuid };
}

async function getSelectedAssetInfo() {
  const selected = getSelectedAssetUuids();
  if (selected.length === 0) {
    throw new Error(t('select_asset'));
  }

  const selectedUuid = selected[0];
  const info = await requestEditor('asset-db', 'query-asset-info', selectedUuid);
  return info || { uuid: selectedUuid };
}

function getSelectedAssetUuids() {
  if (typeof Editor === 'undefined' || !Editor.Selection) {
    return [];
  }

  if (typeof Editor.Selection.getSelected === 'function') {
    const selected = Editor.Selection.getSelected('asset');
    if (Array.isArray(selected)) {
      return selected.filter(Boolean);
    }
  }

  if (typeof Editor.Selection.getLastSelected === 'function') {
    const lastSelected = Editor.Selection.getLastSelected('asset');
    return lastSelected ? [lastSelected] : [];
  }

  return [];
}

function selectAsset(uuid) {
  if (typeof Editor === 'undefined' || !Editor.Selection) {
    return;
  }

  if (typeof Editor.Selection.clear === 'function') {
    Editor.Selection.clear('asset');
  }
  if (typeof Editor.Selection.select === 'function') {
    Editor.Selection.select('asset', uuid);
  }
  if (Editor.Message && typeof Editor.Message.broadcast === 'function') {
    Editor.Message.broadcast('twinkle', uuid);
  }
}

function openResultsPanel() {
  if (typeof Editor === 'undefined' || !Editor.Panel || typeof Editor.Panel.open !== 'function') {
    console.warn(`[${EXTENSION_NAME}] ${t('panel_api_unavailable')}`);
    return;
  }

  Editor.Panel.open(PANEL_NAME);
}

function broadcastResults(results) {
  if (typeof Editor === 'undefined') {
    return;
  }
  if (Editor.Message && typeof Editor.Message.broadcast === 'function') {
    Editor.Message.broadcast(RESULTS_BROADCAST, results);
    return;
  }
  if (Editor.Ipc && typeof Editor.Ipc.sendToPanel === 'function') {
    Editor.Ipc.sendToPanel(PANEL_NAME, 'set-results', results);
  }
}

async function requestEditor(channel, message, ...args) {
  if (typeof Editor === 'undefined') {
    throw new Error(t('editor_api_unavailable'));
  }
  if (Editor.Message && typeof Editor.Message.request === 'function') {
    return Editor.Message.request(channel, message, ...args);
  }
  if (channel === 'asset-db' && message !== 'open-asset' && Editor.assetdb) {
    return requestLegacyAssetDb(message, args);
  }
  if (Editor.Ipc && typeof Editor.Ipc.sendToPanel === 'function') {
    const targetChannel = channel === 'asset-db' && message === 'open-asset' ? 'scene' : channel;
    const targetMessage = message === 'open-asset' ? 'open-scene' : message;
    Editor.Ipc.sendToPanel(targetChannel, targetMessage, ...args);
    return true;
  }
  throw new Error(t('message_api_unavailable'));
}

function requestLegacyAssetDb(message, args) {
  const methodNames = {
    'query-uuid': 'queryUuid',
    'query-url': 'queryUrl',
    'query-path': 'queryPath',
    'query-asset-info': 'queryAssetInfo',
    'query-asset-meta': 'queryMeta',
  };
  const methodName = methodNames[message];
  if (!methodName || typeof Editor.assetdb[methodName] !== 'function') {
    throw new Error(t('legacy_assetdb_unsupported', { message }));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } else {
        resolve(value);
      }
    };
    const callback = (first, second) => {
      if (first instanceof Error || typeof first === 'string' && second === undefined) {
        finish(first);
        return;
      }
      finish(null, second === undefined ? first : second);
    };

    try {
      const result = Editor.assetdb[methodName].apply(Editor.assetdb, args.concat(callback));
      if (result && typeof result.then === 'function') {
        result.then((value) => finish(null, value), finish);
      } else if (result !== undefined && Editor.assetdb[methodName].length <= args.length) {
        finish(null, result);
      }
    } catch (error) {
      finish(error);
    }
  });
}

function createLoadingResults(assetInfo, scanId) {
  return {
    ok: false,
    scanning: true,
    scanId,
    phase: 'preparing',
    append: false,
    target: assetInfo && assetInfo.asset ? assetInfo.asset : assetInfo || null,
    results: [],
    scanned: 0,
    total: 0,
    found: 0,
    durationMs: 0,
    error: t('preparing'),
  };
}

function createEmptyResults() {
  return {
    ok: false,
    target: null,
    results: [],
    scanned: 0,
    durationMs: 0,
    errorKey: 'not_scanned',
    error: t('not_scanned'),
  };
}

function createErrorResults(assetInfo, error) {
  return {
    ok: false,
    target: assetInfo && assetInfo.asset ? assetInfo.asset : assetInfo || null,
    results: [],
    scanned: 0,
    durationMs: 0,
    error: getErrorMessage(error),
  };
}

function withoutInternalFields(target) {
  return {
    uuid: target.uuid,
    url: target.url,
    file: target.file,
    name: target.name,
  };
}

function buildAssetUrl(file) {
  if (!file || !Editor.Project || !Editor.Project.path) {
    return '';
  }
  const relativePath = Path.relative(Path.join(Editor.Project.path, 'assets'), file).replace(/\\/g, '/');
  return relativePath ? `${ASSET_DB_ROOT_URL}/${relativePath}` : ASSET_DB_ROOT_URL;
}

function toProjectAssetPath(file) {
  if (!file || !Editor.Project || !Editor.Project.path) {
    return file || '';
  }
  return Path.relative(Editor.Project.path, file).replace(/\\/g, '/');
}

function getFileName(file, fallback) {
  return file ? Path.basename(file) : fallback;
}

function stringValue(value) {
  return typeof value === 'string' ? value : '';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getErrorMessage(error) {
  if (!error) {
    return t('unknown_error');
  }
  return error.message || String(error);
}
