// preload.js - 在隔离上下文中暴露最小安全 API 给 speaker.html
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    /**
     * 获取拖入/选择的 File 对象的绝对路径（仅 Electron 环境可用）
     * @param {File} file
     * @returns {string} 绝对路径，失败返回空字符串
     */
    getPathForFile: (file) => {
        try {
            return webUtils.getPathForFile(file) || '';
        } catch (e) {
            return '';
        }
    },

    /**
     * 托管书库
     */
    library: {
        list: () => ipcRenderer.invoke('library:list'),
        importFile: (p) => ipcRenderer.invoke('library:import-file', p),
        importFolder: () => ipcRenderer.invoke('library:import-folder'),
        open: (id) => ipcRenderer.invoke('library:open', id),
        remove: (id) => ipcRenderer.invoke('library:remove', id),
        updateProgress: (id, idx, total) => ipcRenderer.invoke('library:progress', id, idx, total)
    },

    /**
     * 朗读期间阻止系统挂起
     */
    power: {
        set: (on) => ipcRenderer.invoke('power:set', on)
    }
});
