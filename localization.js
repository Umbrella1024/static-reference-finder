'use strict';

const zh = require('./i18n/zh');
const en = require('./i18n/en');

exports.createTranslator = function createTranslator(editor) {
    return function translate(key, values = {}) {
        const i18n = editor && editor.I18n;
        const fullKey = `static-reference-finder.${key}`;
        if (i18n && typeof i18n.t === 'function') {
            const translated = i18n.t(fullKey, values);
            if (typeof translated === 'string' && translated !== fullKey) {
                return translated;
            }
        }
        const language = i18n && typeof i18n.getLanguage === 'function' ? i18n.getLanguage() : 'zh';
        const dictionary = /^zh/i.test(language) ? zh : en;
        return (dictionary[key] || en[key] || key).replace(/\{(\w+)\}/g, (match, name) => (
            Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
        ));
    };
};
