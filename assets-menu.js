'use strict';

const EXTENSION_NAME = 'static-reference-finder';
const t = require('./localization').createTranslator(typeof Editor === 'undefined' ? null : Editor);

/**
 * 为资源管理器中的文件增加“查找引用”菜单。
 *
 * Cocos Creator 2.x/3.x 都会把当前资源信息传入这个回调；主进程扫描只依赖
 * uuid/file/url 三个字段，因此不会绑定某一种具体资源类型。
 */
exports.onAssetMenu = function onAssetMenu(assetInfo) {
  if (!isFileAsset(assetInfo)) {
    return [];
  }

  return [
    {
      label: t('find_references'),
      enabled: true,
      click() {
        return requestExtension('findReferences', assetInfo).catch((error) => {
          console.error(`[${EXTENSION_NAME}] ${t('find_failed')}`, error);
        });
      },
    },
  ];
};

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
