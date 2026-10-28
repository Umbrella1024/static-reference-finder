'use strict';

const Fs = require('fs').promises;
const Path = require('path');
const CANCELLED = Symbol('cancelled');
const SERIALIZED = new Set(['.prefab', '.scene', '.fire', '.mtl', '.anim', '.json', '.asset', '.meta', '.pac', '.physic-material', '.render-texture']);
const NODE_FILES = new Set(['.prefab', '.scene', '.fire']);
const isNode = (entry) => entry && ['cc.Node', 'cc_Node', 'cc.Scene'].includes(entry.__type__);
const idOf = (value) => value && Number.isInteger(value.__id__) && value.__id__ >= 0 ? value.__id__ : null;

// 只解释 Cocos 的资源引用对象和对象表，不把普通 UUID 字符串视作引用。
function references(data, nodeResource) {
    const entries = Array.isArray(data) ? data : [data];
    const nodes = new Map();
    if (nodeResource) entries.forEach((entry, index) => { if (isNode(entry)) nodes.set(index, entry); });
    const componentNode = (entry) => entry && nodes.has(idOf(entry.node)) ? idOf(entry.node) : null;
    const records = entries.map((entry) => {
        const refs = [];
        const links = [];
        function visit(value, field) {
            if (!value || typeof value !== 'object') return;
            if (typeof value.__uuid__ === 'string') {
                if (value.__uuid__) refs.push({ uuid: value.__uuid__, field });
                return;
            }
            if (idOf(value) !== null) { links.push({ index: idOf(value), field }); return; }
            Object.keys(value).forEach((key) => {
                const next = Array.isArray(value) ? `${field}[${key}]` : field ? `${field}.${key}` : key;
                visit(value[key], next);
            });
        }
        visit(entry, '');
        return { refs, links };
    });
    function nodePath(nodeId) {
        const names = [];
        const visited = new Set();
        while (nodes.has(nodeId)) {
            if (visited.has(nodeId) || !nodes.get(nodeId)._name) return '';
            visited.add(nodeId);
            names.unshift(nodes.get(nodeId)._name);
            nodeId = idOf(nodes.get(nodeId)._parent);
        }
        return names.join('/');
    }
    const result = [];
    const owned = new Set();
    entries.forEach((entry, owner) => {
        const nodeId = nodes.has(owner) ? owner : componentNode(entry);
        if (nodeId === null) return;
        function collect(index, prefix, active) {
            if (!records[index] || active.has(index)) return;
            active.add(index);
            records[index].refs.forEach((ref, refIndex) => {
                owned.add(`${index}:${refIndex}`);
                result.push(Object.assign({}, ref, {
                    field: prefix ? `${prefix}.${ref.field}` : ref.field,
                    nodePath: nodePath(nodeId), component: entry.__type__ || '',
                }));
            });
            records[index].links.forEach((link) => {
                // 跨节点或组件的 __id__ 不是所有权；共享普通对象则分别从各自 owner 展开。
                if (nodes.has(link.index) || componentNode(entries[link.index]) !== null) return;
                collect(link.index, prefix ? `${prefix}.${link.field}` : link.field, active);
            });
            active.delete(index);
        }
        collect(owner, '', new Set());
    });
    records.forEach((record, index) => record.refs.forEach((ref, refIndex) => {
        if (!owned.has(`${index}:${refIndex}`)) result.push(Object.assign({}, ref, {
            nodePath: '', component: entries[index] && entries[index].__type__ || '',
        }));
    }));
    return result;
}

exports.scanMissingReferences = async function scanMissingReferences(assetsRoot, options) {
    const startedAt = Date.now();
    const t = options.t || require('./localization').createTranslator(null);
    const cache = new Map();
    const groups = new Map();
    const warnings = new Map();
    let scanned = 0;
    let checked = 0;
    let missingCount = 0;
    let current = '';
    let phase = 'scanning';
    let lastProgress = 0;
    const assetPath = (file) => `assets/${Path.relative(assetsRoot, file).split(Path.sep).join('/')}`;
    function checkCurrent() { if (options.isCurrent && !options.isCurrent()) throw CANCELLED; }
    function warn(file, error) {
        const previous = warnings.get(file) || [];
        previous.push(error.message || String(error));
        warnings.set(file, previous);
    }
    function snapshot() {
        return {
            phase, current, scanned, checked, missingCount, groups: Array.from(groups.values()), skipped: warnings.size,
            warnings: Array.from(warnings, ([file, errors]) => `${assetPath(file)}: ${errors.join('; ')}`),
            complete: warnings.size === 0, durationMs: Date.now() - startedAt,
        };
    }
    function progress(force = false) {
        checkCurrent();
        if (options.onProgress && (force || Date.now() - lastProgress >= 100)) {
            lastProgress = Date.now();
            options.onProgress(snapshot());
        }
    }
    function waitForQuery(uuid) {
        return new Promise((resolve, reject) => {
            const deadline = Date.now() + (options.queryTimeoutMs || 5000);
            let timer;
            function poll() {
                try { checkCurrent(); } catch (error) { reject(error); return; }
                if (Date.now() >= deadline) { reject(new Error(t('missing_query_timeout', { uuid }))); return; }
                timer = setTimeout(poll, Math.min(50, deadline - Date.now()));
            }
            poll();
            Promise.resolve().then(() => options.resolveAsset(uuid)).then(resolve, reject).finally(() => clearTimeout(timer));
        });
    }
    async function resolve(uuid) {
        if (!cache.has(uuid)) cache.set(uuid, (async () => {
            const info = await waitForQuery(uuid);
            checkCurrent();
            checked += 1;
            if (info === null) return false;
            if (!info || !info.uuid || info.imported === false || info.invalid) throw new Error(t('missing_query_invalid', { uuid }));
            // 子资源和内置虚拟资源的 file 不一定是物理文件，不能以此误判其不存在。
            if (info.file && Path.isAbsolute(info.file) && !info.readonly && !uuid.includes('@') && !info.isSubAsset) {
                try { await Fs.stat(info.file); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
            }
            return true;
        })());
        return cache.get(uuid);
    }
    async function scanFile(file) {
        checkCurrent();
        current = assetPath(file);
        phase = 'scanning';
        scanned += 1;
        let handle;
        let data;
        try {
            handle = await Fs.open(file, 'r');
            const prefix = Buffer.alloc(512);
            const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
            const head = prefix.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '').trimStart();
            if (!SERIALIZED.has(Path.extname(file).toLowerCase()) && !/^[\[{]/.test(head)) return;
            data = JSON.parse((await handle.readFile('utf8')).replace(/^\uFEFF/, ''));
        } catch (error) {
            warn(file, error);
            return;
        } finally {
            if (handle) await handle.close();
            progress();
        }
        checkCurrent();
        const ownerFile = file.toLowerCase().endsWith('.meta') ? file.slice(0, -5) : file;
        const nodeResource = NODE_FILES.has(Path.extname(ownerFile).toLowerCase());
        const refs = references(data, file === ownerFile && nodeResource);
        const issues = [];
        phase = 'checking';
        for (const ref of refs) {
            checkCurrent();
            progress();
            try {
                if (!await resolve(ref.uuid)) issues.push(Object.assign({}, ref, { source: assetPath(file) }));
            } catch (error) {
                if (error === CANCELLED) throw error;
                warn(file, new Error(`${ref.uuid}: ${error.message || String(error)}`));
            }
        }
        if (issues.length) {
            const previous = groups.get(ownerFile);
            groups.set(ownerFile, {
                file: ownerFile, path: assetPath(ownerFile), name: Path.basename(ownerFile), nodeResource,
                issues: (previous ? previous.issues : []).concat(issues),
            });
            missingCount += issues.length;
            progress();
        }
    }
    async function collect(directory) {
        checkCurrent();
        let entries;
        try { entries = await Fs.readdir(directory, { withFileTypes: true }); } catch (error) { warn(directory, error); return; }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            checkCurrent();
            if (entry.isSymbolicLink()) continue;
            const file = Path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== '.git') await collect(file);
            } else if (entry.isFile()) await scanFile(file);
        }
    }
    try {
        progress(true);
        await collect(assetsRoot);
        checkCurrent();
        phase = 'completed';
        progress(true);
        return snapshot();
    } catch (error) {
        if (error === CANCELLED) return null;
        throw error;
    }
};
