'use strict';

const Fs = require('fs').promises;
const Path = require('path');
const createTranslator = require('./localization').createTranslator;
let moveQueue = Promise.resolve();

exports.moveAssets = function moveAssets(editor, inputs) {
    const assets = Array.isArray(inputs) ? inputs.slice() : [];
    const job = moveQueue.then(() => moveBatch(editor, assets));
    moveQueue = job.catch(() => {});
    return job;
};

function within(root, file) {
    const relative = Path.relative(root, file);
    return relative !== '..' && !relative.startsWith(`..${Path.sep}`) && !Path.isAbsolute(relative);
}
function nameKey(value) { return Path.sep === '\\' ? value.toLowerCase() : value; }
function displayPath(url) { return String(url).replace(/^db:\/\//, ''); }

async function moveBatch(editor, inputs) {
    const t = createTranslator(editor);
    const request = (method, ...args) => editor.Message.request('asset-db', method, ...args);
    const results = [];
    try {
        if (!inputs.length) throw new Error(t('move_no_files'));
        const assetsRoot = await Fs.realpath(Path.join(editor.Project.path, 'assets'));
        const choice = await editor.Dialog.select({ title: t('move_choose_folder'), type: 'directory', path: assetsRoot, multi: false });
        if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths.length) {
            return { ok: true, canceled: true, results };
        }
        const target = await Fs.realpath(choice.filePaths[0]);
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
        for (const input of inputs) {
            let from = input.url || input.file || input.uuid || '';
            try {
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
                    continue;
                }
                const original = Path.basename(file);
                const parsed = Path.parse(original);
                let name = original;
                let index = 1;
                while (occupied.has(nameKey(name))) name = `${parsed.name}_${index++}${parsed.ext}`;
                occupied.add(nameKey(name));
                const destination = `${targetUrl}/${name}`;
                // move-asset 要求源 URL；UUID 仅用于查询和移动后回查。
                const moved = await request('move-asset', info.url, destination, { overwrite: false, rename: false });
                if (!moved) throw new Error(t('move_no_result'));
                const latest = await request('query-asset-info', info.uuid);
                if (!latest || latest.uuid !== info.uuid || !latest.url || nameKey(latest.url) !== nameKey(destination)) {
                    throw new Error(t('move_unverified'));
                }
                results.push({ ok: true, uuid: info.uuid, from, to: latest.url });
            } catch (error) {
                results.push({ ok: false, from, error: error.message || String(error) });
            }
        }
    } catch (error) {
        await editor.Dialog.error(t('move_failed'), { title: t('title'), detail: error.message || String(error) });
        return { ok: false, results, error: error.message || String(error) };
    }
    const success = results.filter((item) => item.ok).length;
    const failed = results.length - success;
    const detail = [t('move_summary', { success, failed })].concat(results.map((item) => (
        item.ok
            ? t(item.unchanged ? 'move_unchanged_line' : 'move_success_line', { from: displayPath(item.from), to: displayPath(item.to) })
            : t('move_failure_line', { from: displayPath(item.from), error: item.error })
    ))).join('\n\n');
    const method = !failed ? 'info' : success ? 'warn' : 'error';
    await editor.Dialog[method](t(!failed ? 'move_success' : success ? 'move_partial' : 'move_failed'), { title: t('title'), detail });
    return { ok: !failed, results };
}
