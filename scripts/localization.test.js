'use strict';

const Assert = require('node:assert/strict');
const Fs = require('node:fs');
const Path = require('node:path');
const Vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { createTranslator } = require('../localization');
const zh = require('../i18n/zh');
const en = require('../i18n/en');
const manifest = require('../package.json');

test('Chinese and English dictionaries cover the same messages and formatting variables', () => {
    Assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
    for (const key of Object.keys(zh)) {
        Assert.ok(en[key].length > 0);
        Assert.doesNotMatch(en[key], /[\u4e00-\u9fff]/);
        const placeholders = (value) => (value.match(/\{\w+\}/g) || []).sort();
        Assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), key);
    }
});

test('uses the native Creator i18n namespace and interpolates progress in both languages', () => {
    let language = 'en';
    const calls = [];
    const t = createTranslator({ I18n: {
        getLanguage: () => language,
        t(key, values) {
            calls.push(key);
            const text = (language === 'en' ? en : zh)[key.replace('static-reference-finder.', '')];
            return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
        },
    } });
    Assert.equal(t('collecting', { count: 100 }), 'Collecting resources: 100 files');
    language = 'zh';
    Assert.equal(t('collecting', { count: 200 }), '正在收集资源：200 个');
    Assert.deepEqual(calls, ['static-reference-finder.collecting', 'static-reference-finder.collecting']);
});

test('language-region codes fall back to the bundled language without exposing missing keys', () => {
    for (const [language, expected] of [['zh-CN', '重新扫描'], ['en-US', 'Rescan'], ['fr', 'Rescan']]) {
        const t = createTranslator({ I18n: { getLanguage: () => language, t: (key) => key } });
        Assert.equal(t('rescan'), expected);
    }
});

test('extension description, window title and extension menu labels resolve in both languages', () => {
    for (const dictionary of [zh, en]) {
        const resolve = (value) => value.replace(/i18n:static-reference-finder\.([\w]+)/g, (_, key) => {
            Assert.ok(dictionary[key], `Missing translation: ${key}`);
            return dictionary[key];
        });
        Assert.equal(resolve(manifest.description), dictionary.description);
        Assert.equal(resolve(manifest.panels.results.title), dictionary.title);
        Assert.equal(resolve(manifest.contributions.menu[0].label), dictionary.find_selected);
        Assert.equal(resolve(manifest.contributions.menu[0].path), `i18n:menu.extension/${dictionary.title}`);
    }
});

test('asset context menu follows the editor language and still starts the reference scan', async () => {
    for (const [language, expected] of [['zh', '静态引用查找器 → 查找引用'], ['en', 'Static Reference Finder → Find References']]) {
        const calls = [];
        const menuModule = { exports: {} };
        Vm.runInNewContext(Fs.readFileSync(Path.join(__dirname, '../assets-menu.js'), 'utf8'), {
            module: menuModule, exports: menuModule.exports, console,
            require: createRequire(Path.join(__dirname, '../assets-menu.js')),
            Editor: {
                I18n: { getLanguage: () => language, t: (key) => key },
                Message: { async request(...args) { calls.push(args); } },
            },
        });
        const asset = { uuid: 'target-uuid', file: 'texture.png' };
        const menu = menuModule.exports.onAssetMenu(asset);
        Assert.equal(menu[0].label, expected);
        await menu[0].click();
        Assert.deepEqual(calls, [['static-reference-finder', 'findReferences', asset]]);
    }
});
