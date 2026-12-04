// Ebook Reader - Electron 主进程
// 功能：窗口管理、最小化到托盘、全局快捷键控制语音朗读
const { app, BrowserWindow, Tray, Menu, globalShortcut, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs').promises;

let win = null;
let tray = null;
let isQuitting = false;

// 全局快捷键（可修改后重启应用生效）
const TOGGLE_SHORTCUT = 'CmdOrCtrl+Shift+P';

// IPC：按绝对路径读取文件，供书架直接打开
// 返回 { ok: true, data: ArrayBuffer, name } 或 { ok: false, error }
ipcMain.handle('read-file-by-path', async (event, filePath) => {
    try {
        if (typeof filePath !== 'string' || !filePath) {
            return { ok: false, error: 'invalid path' };
        }
        const buf = await fs.readFile(filePath);
        return {
            ok: true,
            name: path.basename(filePath),
            // Buffer -> ArrayBuffer，供渲染进程构造 File/Blob
            data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        };
    } catch (err) {
        return { ok: false, error: err.code || err.message };
    }
});

function createWindow() {
    win = new BrowserWindow({
        width: 1100,
        height: 800,
        title: '电子书朗读',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js'),
            // 关键：窗口隐藏/失焦时不节流，保证语音朗读不中断
            backgroundThrottling: false
        }
    });

    win.loadFile(path.join(__dirname, 'speaker.html'));

    // 点击关闭按钮 → 隐藏到托盘，而非退出
    win.on('close', (event) => {
        if (!isQuitting) {
            event.preventDefault();
            win.hide();
        }
    });

    win.on('closed', () => { win = null; });
}

function toggleSpeak() {
    if (!win) return;
    // 调用 speaker.html 中定义的 toggleSpeak() 全局函数
    win.webContents.executeJavaScript(
        'typeof toggleSpeak === "function" && toggleSpeak()'
    );
}

function showWindow() {
    if (win) {
        win.show();
        win.focus();
    }
}

function createTray() {
    // 16x16 纯色模板图标，无需外部图片资源
    const icon = nativeImage.createFromDataURL(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR4nGNgGAWDHjAyMDAw/P//nwEDICF8+fLlv3//MoDxFy9e/GfAAJgMJAwU9u/fz4BBIAkUDAb8/8+AQeDfPwYMAv//MzAwMDAwYhBIhEoGAgwAAP//5e0S2byO9a8AAAAASUVORK5CYII='
    );
    tray = new Tray(icon);
    tray.setToolTip('电子书朗读 (Cmd+Shift+P 暂停/继续)');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: '显示窗口', click: showWindow },
        { label: '播放/暂停', accelerator: 'CmdOrCtrl+Shift+P', click: toggleSpeak },
        { type: 'separator' },
        { label: '退出', click: () => { isQuitting = true; app.quit(); } }
    ]));
    tray.on('click', showWindow);
}

function registerShortcuts() {
    const ok = globalShortcut.register(TOGGLE_SHORTCUT, toggleSpeak);
    if (!ok) {
        console.error(`全局快捷键 ${TOGGLE_SHORTCUT} 注册失败，可能被其他应用占用`);
    }
}

app.whenReady().then(() => {
    createWindow();
    createTray();
    registerShortcuts();

    app.on('activate', () => {
        // macOS 点击 Dock 图标时恢复窗口
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
        else showWindow();
    });
});

// 所有窗口关闭时不退出（驻留托盘），显式退出走托盘菜单
app.on('window-all-closed', () => { /* 保持托盘驻留 */ });

app.on('before-quit', () => { isQuitting = true; });

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
});
