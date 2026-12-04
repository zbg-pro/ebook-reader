// preload.js - 在隔离上下文中暴露最小安全 API 给 speaker.html
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    /**
     * 按绝对路径读取文件（供书架直接打开）
     * @param {string} filePath
     * @returns {Promise<{ok:boolean, name?:string, data?:ArrayBuffer, error?:string}>}
     */
    readFileByPath: (filePath) => ipcRenderer.invoke('read-file-by-path', filePath),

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
    }
});
