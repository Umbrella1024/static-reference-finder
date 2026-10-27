'use strict';

const Fs = require('fs');
const Path = require('path');
const Crypto = require('crypto');
const BLOCK_SIZE = 64 * 1024;
const CANCELLED = Symbol('cancelled');
const EXCLUDED_EXTENSIONS = new Set(['.meta', '.pac']);

exports.scanDuplicates = async function scanDuplicates(assetsRoot, options = {}) {
    const startedAt = Date.now();
    const files = [];
    const warnings = new Map();
    const sizes = new Map();
    const hashes = new Map();
    const groups = [];
    let phase = 'collecting';
    let hashed = 0;
    let processed = 0;
    let lastProgress = 0;

    function checkCurrent() {
        if (options.isCurrent && !options.isCurrent()) throw CANCELLED;
    }
    function assetPath(file) {
        return `assets/${Path.relative(assetsRoot, file).split(Path.sep).join('/')}`;
    }
    function warn(file, error) {
        warnings.set(file, `${assetPath(file)}: ${error.message}`);
    }
    function snapshot() {
        return {
            phase, scanned: files.length, total: phase === 'collecting' ? 0 : files.length,
            hashed, processed, groups: groups.slice(), skipped: warnings.size,
            warnings: Array.from(warnings.values()), durationMs: Date.now() - startedAt,
            duplicateFiles: groups.reduce((sum, group) => sum + group.files.length, 0),
            reclaimableBytes: groups.reduce((sum, group) => sum + group.size * (group.files.length - 1), 0),
        };
    }
    function progress(force = false) {
        checkCurrent();
        const now = Date.now();
        if (options.onProgress && (force || now - lastProgress >= 100)) {
            lastProgress = now;
            options.onProgress(snapshot());
        }
    }
    async function unchanged(file) {
        const stat = await Fs.promises.stat(file.file);
        if (stat.size !== file.size || stat.mtimeMs !== file.mtimeMs || stat.ctimeMs !== file.ctimeMs) {
            throw new Error('File changed during scan');
        }
    }
    async function collect(directory) {
        checkCurrent();
        let entries;
        try {
            entries = await Fs.promises.readdir(directory, { withFileTypes: true });
        } catch (error) {
            warn(directory, error);
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            checkCurrent();
            const file = Path.join(directory, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                if (entry.name !== '.git' && entry.name !== 'library' && entry.name !== 'temp') await collect(file);
            } else if (entry.isFile() && !EXCLUDED_EXTENSIONS.has(Path.extname(entry.name).toLowerCase())) {
                try {
                    const stat = await Fs.promises.stat(file);
                    const record = { file, path: assetPath(file), name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
                    files.push(record);
                    if (!sizes.has(record.size)) sizes.set(record.size, []);
                    sizes.get(record.size).push(record);
                } catch (error) {
                    warn(file, error);
                }
                progress();
            }
        }
    }
    async function hashFile(file) {
        const hash = Crypto.createHash('sha256');
        let bytes = 0;
        const stream = Fs.createReadStream(file.file, { highWaterMark: BLOCK_SIZE });
        try {
            for await (const chunk of stream) {
                checkCurrent();
                hash.update(chunk);
                bytes += chunk.length;
                progress();
            }
            if (bytes !== file.size) throw new Error('File changed during scan');
            await unchanged(file);
            return hash.digest('hex');
        } finally {
            stream.destroy();
        }
    }
    async function readBlock(handle, buffer, position, file) {
        let length = 0;
        while (length < buffer.length) {
            checkCurrent();
            let result;
            try {
                result = await handle.read(buffer, length, buffer.length - length, position + length);
            } catch (error) {
                error.path = file;
                throw error;
            }
            if (!result.bytesRead) break;
            length += result.bytesRead;
        }
        return length;
    }
    async function equalBytes(left, right) {
        const leftHandle = await Fs.promises.open(left.file, 'r');
        let rightHandle;
        try {
            rightHandle = await Fs.promises.open(right.file, 'r');
            const a = Buffer.alloc(BLOCK_SIZE);
            const b = Buffer.alloc(BLOCK_SIZE);
            let position = 0;
            while (true) {
                checkCurrent();
                const aLength = await readBlock(leftHandle, a, position, left.file);
                const bLength = await readBlock(rightHandle, b, position, right.file);
                if (aLength !== bLength || !a.subarray(0, aLength).equals(b.subarray(0, bLength))) return false;
                if (!aLength) return position === left.size;
                position += aLength;
                progress();
            }
        } finally {
            await leftHandle.close();
            if (rightHandle) await rightHandle.close();
        }
    }

    try {
        await Fs.promises.access(assetsRoot);
        progress(true);
        await collect(assetsRoot);
        phase = 'hashing';
        progress(true);
        for (const candidates of Array.from(sizes.values())) {
            if (candidates.length < 2) continue;
            for (const file of candidates) {
                checkCurrent();
                try {
                    const hash = await hashFile(file);
                    const key = `${file.size}:${hash}`;
                    if (!hashes.has(key)) hashes.set(key, []);
                    hashes.get(key).push(file);
                    hashed += 1;
                } catch (error) {
                    if (error === CANCELLED) throw error;
                    warn(file.file, error);
                }
                progress();
            }
        }
        phase = 'comparing';
        progress(true);
        for (const candidates of Array.from(hashes.values())) {
            if (candidates.length < 2) continue;
            const partitions = [];
            for (const file of candidates) {
                checkCurrent();
                try {
                    await unchanged(file);
                    let match;
                    for (const partition of partitions) {
                        while (partition.length) {
                            try {
                                await unchanged(partition[0]);
                                if (await equalBytes(partition[0], file)) match = partition;
                                break;
                            } catch (error) {
                                if (error === CANCELLED || error.path === file.file) throw error;
                                warn(partition[0].file, error);
                                partition.shift();
                            }
                        }
                        if (match) break;
                    }
                    if (match) match.push(file);
                    else partitions.push([file]);
                } catch (error) {
                    if (error === CANCELLED) throw error;
                    warn(file.file, error);
                }
                processed += 1;
                progress();
            }
            for (const partition of partitions) {
                if (partition.length >= 2) groups.push({ size: partition[0].size, files: partition });
            }
            progress();
        }
        for (let index = groups.length - 1; index >= 0; index -= 1) {
            const group = groups[index];
            const valid = [];
            for (const file of group.files) {
                checkCurrent();
                try {
                    await unchanged(file);
                    valid.push(file);
                } catch (error) {
                    warn(file.file, error);
                }
            }
            group.files = valid.sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({
                file: file.file, path: file.path, name: file.name, size: file.size,
            }));
            if (group.files.length < 2) groups.splice(index, 1);
        }
        groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1) || a.files[0].path.localeCompare(b.files[0].path));
        checkCurrent();
        phase = 'completed';
        return snapshot();
    } catch (error) {
        if (error === CANCELLED) return null;
        throw error;
    }
};
