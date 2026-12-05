// Ebook Reader - Electron 主进程
// 功能：窗口管理、最小化到托盘、全局快捷键控制语音朗读
const { app, BrowserWindow, Tray, Menu, globalShortcut, nativeImage, ipcMain, dialog, powerSaveBlocker } = require('electron');
const path = require('path');
const { createLibrary } = require('./library');

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    app.quit();
}

let library = null;
function getLibrary() {
    if (!library) {
        library = createLibrary({
            baseDir: app.getPath('userData')
        });
    }
    return library;
}

let win = null;
let tray = null;
let isQuitting = false;

// 全局快捷键（可修改后重启应用生效）
const TOGGLE_SHORTCUT = 'CmdOrCtrl+Shift+P';

// 托管书库（书只按 id 读取托管副本）

// 托管书库
ipcMain.handle('library:list', () => getLibrary().list());
ipcMain.handle('library:import-file', (event, p) => getLibrary().importFile(p));
ipcMain.handle('library:import-folder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'canceled' };
    return getLibrary().importFolder(r.filePaths[0]);
});
ipcMain.handle('library:open', (event, id) => getLibrary().readBook(id));
ipcMain.handle('library:remove', (event, id) => getLibrary().remove(id));
ipcMain.handle('library:progress', (event, id, idx, total) => getLibrary().updateProgress(id, idx, total));

// 朗读期间阻止 macOS App Nap / 系统挂起（只在播放时持有）
let powerBlockerId = null;
ipcMain.handle('power:set', (event, on) => {
    if (on) {
        if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
            powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        }
    } else if (powerBlockerId !== null) {
        try { powerSaveBlocker.stop(powerBlockerId); } catch (e) {}
        powerBlockerId = null;
    }
    return { ok: true };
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

if (gotSingleInstanceLock) {
    app.on('second-instance', () => {
        if (win) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
        } else {
            createWindow();
        }
    });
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

app.whenReady().then(async () => {
    if (!gotSingleInstanceLock) return;
    await getLibrary().ensure();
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
