'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const t = require('./localization').createTranslator(typeof Editor === 'undefined' ? null : Editor);

/**
 * 为资源管理器中的文件增加带插件名前缀的引用查询和移动菜单。
 *
 * Cocos Creator 2.x/3.x 都会把当前资源信息传入这个回调；主进程扫描只依赖
 * uuid/file/url 三个字段，因此不会绑定某一种具体资源类型。
 */
exports.onAssetMenu = function onAssetMenu(assetInfo) {
  const assets = Array.isArray(assetInfo) ? assetInfo : [assetInfo];
  const first = assets[0];
  if (!isFileAsset(first)) {
    return [];
  }

  return [
    {
      label: contextLabel('find_references'),
      enabled: true,
      click() {
        return requestExtension('findReferences', first).catch((error) => {
          console.error(`[${EXTENSION_NAME}] ${t('find_failed')}`, error);
        });
      },
    },
    {
      label: contextLabel('move_to_folder'),
      enabled: !first.readonly && !(first.uuid || '').includes('@'),
      click() {
        let selectedAssets = assets;
        if (assets.length === 1 && Editor.Selection && typeof Editor.Selection.getSelected === 'function') {
          const selected = Editor.Selection.getSelected('asset');
          if (Array.isArray(selected) && selected.includes(first.uuid)) {
            selectedAssets = selected.map((uuid) => ({ uuid }));
          }
        }
        return requestExtension('moveAssetsToFolder', selectedAssets).catch((error) => {
          if (Editor.Dialog && typeof Editor.Dialog.error === 'function') {
            return Editor.Dialog.error(t('move_failed'), { title: t('title'), detail: error.message || String(error) });
          }
          console.error(`[${EXTENSION_NAME}] ${t('move_failed')}`, error);
        });
      },
    },
  ];
};

function contextLabel(action) {
  return t('context_action', { plugin: t('title'), action: t(action) });
}

function isFileAsset(assetInfo) {
  if (!assetInfo || assetInfo.isDirectory) {
    return false;
  }

  return Boolean(assetInfo.uuid || assetInfo.file || assetInfo.url);
}

function requestExtension(methodName, payload) {
  if (typeof Editor !== 'undefined' && Editor.Message && typeof Editor.Message.request === 'function') {
    return Editor.Message.request(EXTENSION_NAME, methodName, payload);
  }
  if (typeof Editor !== 'undefined' && Editor.Ipc && typeof Editor.Ipc.sendToMain === 'function') {
    try {
      Editor.Ipc.sendToMain(`${EXTENSION_NAME}:${methodName}`, payload);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  return Promise.reject(new Error(t('message_api_unavailable')));
}
