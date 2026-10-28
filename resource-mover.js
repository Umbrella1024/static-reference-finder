'use strict';

const Fs = require('fs').promises;
const Path = require('path');
const createTranslator = require('./localization').createTranslator;
let moveQueue = Promise.resolve();

exports.moveAssets = function moveAssets(editor, inputs, options = {}) {
    let assets = Array.isArray(inputs) ? inputs.slice() : [];
    if (assets.length === 1 && editor.Selection && typeof editor.Selection.getSelected === 'function') {
        const selected = editor.Selection.getSelected('asset');
        if (Array.isArray(selected) && selected.includes(assets[0].uuid)) {
            assets = selected.map((uuid) => ({ uuid }));
        }
    }
    const job = moveQueue.then(() => moveBatch(editor, assets, options));
    moveQueue = job.catch(() => {});
    return job;
};

function within(root, file) {
    const relative = Path.relative(root, file);
    return relative !== '..' && !relative.startsWith(`..${Path.sep}`) && !Path.isAbsolute(relative);
}
function nameKey(value) { return Path.sep === '\\' ? value.toLowerCase() : value; }
function displayPath(url) { return String(url).replace(/^db:\/\//, ''); }

function withTimeout(promise, milliseconds, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), milliseconds);
        Promise.resolve(promise).then(resolve, reject).finally(() => clearTimeout(timer));
    });
}

async function confirmMove(editor, info, destination, timeout, t) {
    let writeError;
    // 写请求和状态回查分开等待，避免已移动却一直等不到回执时堵住整个批次。
    const writing = editor.Message.request('asset-db', 'move-asset', info.url, destination,
        { overwrite: false, rename: false });
    Promise.resolve(writing).catch((error) => { writeError = error; });
    const deadline = Date.now() + timeout;
    do {
        try {
            const latest = await withTimeout(editor.Message.request('asset-db', 'query-asset-info', info.uuid),
                Math.max(1, deadline - Date.now()), t('move_query_timeout'));
            if (latest && latest.uuid === info.uuid && latest.url && nameKey(latest.url) === nameKey(destination)
                && (await Fs.stat(latest.file)).isFile()) return latest;
        } catch (error) {
            if (Date.now() >= deadline) throw writeError || error;
        }
        if (writeError) throw writeError;
        if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, Math.min(100, timeout / 10, deadline - Date.now())));
    } while (Date.now() < deadline);
    throw new Error(t('move_unverified'));
}

async function moveBatch(editor, inputs, options) {
    const t = createTranslator(editor);
    const timeout = options.verificationTimeoutMs || 15000;
    const request = (method, ...args) => withTimeout(editor.Message.request('asset-db', method, ...args), timeout, t('move_query_timeout'));
    const results = [];
    function progress(phase, index = 0, current = '') {
        if (options.onProgress) options.onProgress({ phase, index, total: inputs.length, current: displayPath(current), results: results.slice() });
    }
    async function finish(result, type, message, detail) {
        result.report = {
            type, message,
            options: { title: t('title'), detail, buttons: [t('confirm')], default: 0, cancel: 0 },
        };
        if (options.showResult !== false) await editor.Dialog[type](message, result.report.options);
        return result;
    }
    try {
        if (!inputs.length) throw new Error(t('move_no_files'));
        progress('choosing');
        const assetsRoot = await Fs.realpath(Path.join(editor.Project.path, 'assets'));
        const choice = await editor.Dialog.select({ title: t('move_choose_folder'), type: 'directory', path: assetsRoot, multi: false });
        if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths.length) {
            return { ok: true, canceled: true, results };
        }
        const target = await Fs.realpath(choice.filePaths[0]);
        progress('target');
        if (!within(assetsRoot, target) || !(await Fs.stat(target)).isDirectory()) throw new Error(t('move_invalid_folder'));
        const relative = Path.relative(assetsRoot, target).split(Path.sep).join('/');
        const targetUrl = `db://assets${relative ? `/${relative}` : ''}`;
        if (relative) {
            const folder = await request('query-asset-info', targetUrl);
            if (!folder || !folder.isDirectory || folder.readonly) throw new Error(t('move_invalid_folder'));
        }
        const occupied = new Set();
        (await Fs.readdir(target)).forEach((name) => {
            occupied.add(nameKey(name));
            if (name.toLowerCase().endsWith('.meta')) occupied.add(nameKey(name.slice(0, -5)));
        });
        const seen = new Set();
        for (const [inputIndex, input] of inputs.entries()) {
            let from = input.url || input.file || input.uuid || '';
            try {
                progress('querying', inputIndex + 1, from);
                const info = await request('query-asset-info', input.uuid || input.url || input.file);
                if (!info || !info.uuid) throw new Error(t('move_asset_missing'));
                if (seen.has(info.uuid)) continue;
                seen.add(info.uuid);
                from = info.url || from;
                if (info.isDirectory || info.readonly || info.uuid.includes('@') || info.imported === false) {
                    throw new Error(t('move_invalid_asset'));
                }
                const file = await Fs.realpath(info.file);
                if (!within(assetsRoot, file) || !(await Fs.stat(file)).isFile() || Path.extname(file).toLowerCase() === '.meta') {
                    throw new Error(t('move_invalid_asset'));
                }
                if (Path.relative(Path.dirname(file), target) === '') {
                    results.push({ ok: true, uuid: info.uuid, from, to: info.url, unchanged: true });
                    progress('processed', inputIndex + 1, from);
                    continue;
                }
                const original = Path.basename(file);
                const parsed = Path.parse(original);
                let name = original;
                let index = 1;
                while (occupied.has(nameKey(name))) name = `${parsed.name}_${index++}${parsed.ext}`;
                occupied.add(nameKey(name));
                const destination = `${targetUrl}/${name}`;
                progress('moving', inputIndex + 1, from);
                const latest = await confirmMove(editor, info, destination, timeout, t);
                results.push({ ok: true, uuid: info.uuid, from, to: latest.url });
            } catch (error) {
                results.push({ ok: false, from, error: error.message || String(error) });
            }
            progress('processed', inputIndex + 1, from);
        }
    } catch (error) {
        const detail = error.message || String(error);
        return finish({ ok: false, results, error: detail }, 'error', t('move_failed'), detail);
    }
    const success = results.filter((item) => item.ok).length;
    const failed = results.length - success;
    const detail = [t('move_summary', { success, failed })].concat(results.map((item) => (
        item.ok
            ? t(item.unchanged ? 'move_unchanged_line' : 'move_success_line', { from: displayPath(item.from), to: displayPath(item.to) })
            : t('move_failure_line', { from: displayPath(item.from), error: item.error })
    ))).join('\n\n');
    const method = !failed ? 'info' : success ? 'warn' : 'error';
    return finish({ ok: !failed, results }, method, t(!failed ? 'move_success' : success ? 'move_partial' : 'move_failed'), detail);
}
