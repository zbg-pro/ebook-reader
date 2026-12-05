# 电子书朗读器 - macOS 打包指南

基于 Electron 的桌面应用，支持托盘驻留与全局快捷键控制语音朗读。

## 功能特性

- **语音朗读**：TXT / EPUB / PDF 解析 + Web Speech API 朗读，支持暂停/继续/停止
- **全局快捷键**：`Cmd + Shift + P` 切换暂停/继续（系统任何位置有效）
- **托盘驻留**：关闭窗口最小化到菜单栏，后台朗读不中断
- **智能书架**：
  - 自动记录阅读位置、进度、打开次数
  - **点击书架直接打开**（Electron 环境记录文件绝对路径，无需重复选择）
  - 文件被移动/删除时自动回退到文件选择框，重新选择后更新路径
  - 旧书架数据（无路径）自动兼容，行为不变

## 环境要求

- macOS（Apple Silicon / Intel 均可）
- Node.js ≥ 18（建议 20+）
- npm

## 安装依赖

```bash
cd tools/ebook-reader
npm install
```

## 本地开发调试

```bash
npm start
```

- 启动后窗口打开 `speaker.html`
- 点击关闭按钮 → 最小化到顶部菜单栏托盘
- 托盘菜单：显示窗口 / 播放暂停 / 退出
- **全局快捷键**：`Cmd + Shift + P`（在系统任何位置有效）
  - 播放中 → 暂停
  - 暂停 / 未播放 → 播放或继续

## 打包产物

### 一键打包（.app + .dmg + .zip）

```bash
npm run dist
```

产物输出到 `dist/`：

| 文件 | 说明 |
|------|------|
| `dist/mac-arm64/电子书朗读.app` | 可直接运行的应用（M 系列芯片） |
| `dist/电子书朗读-1.0.0-arm64.dmg` | DMG 安装镜像（拖拽安装） |
| `dist/电子书朗读-1.0.0-arm64-mac.zip` | ZIP 压缩包 |

### 快速打包（仅 .app，免压缩）

```bash
npm run pack
```

产物：`dist/mac-arm64/电子书朗读.app`

## 使用方式

1. **本地直接运行**：双击 `dist/mac-arm64/电子书朗读.app`
   - 首次打开若提示"无法验证开发者"，右键 → 打开
2. **安装到应用程序**：双击 `.dmg`，将应用拖入 `Applications` 文件夹

## 发给别人（未签名）

未签名的 `.app` 通过微信 / 邮件 / AirDrop / 网盘传输会被 Gatekeeper 拦截，
表现为"无法打开，因为 Apple 无法检查其是否包含恶意软件"，或直接提示"已损坏"。

接收方执行一次：

```bash
xattr -dr com.apple.quarantine "/Applications/电子书朗读.app"
```

或打开「系统设置 → 隐私与安全性」，在底部点「仍要打开」（macOS 15 起右键 → 打开已被取消）。

Apple Silicon 上若仍提示无法打开，可在本机补一次 ad-hoc 签名：

```bash
codesign --force --deep -s - "/Applications/电子书朗读.app"
```

注意：ad-hoc 签名只满足 Apple Silicon 内核的启动要求，不能通过 Gatekeeper；
要让对方双击无感打开，只能走 Apple Developer Program（99 美元/年）+ 公证。

## 自定义配置

### 修改全局快捷键

编辑 `main.js` 第 11 行：

```js
const TOGGLE_SHORTCUT = 'CmdOrCtrl+Shift+P';
```

可改为其他组合，如 `F9`、`CmdOrCtrl+Shift+Space` 等，重启应用生效。

### 自定义应用图标

放置一张 **512×512 PNG** 图片到 `assets/icon.png`，重新执行 `npm run dist` 即可自动生效。

### 打包 Intel 版本

当前默认打包当前机器架构（arm64）。如需 Intel 版本：

```bash
npx electron-builder --mac --x64
```

或同时打两个架构（Universal）：

```bash
npx electron-builder --mac --universal
```

## 技术说明

- **主进程**：`main.js`（窗口管理、托盘、全局快捷键、IPC 文件读取）
- **preload**：`preload.js`（contextBridge 暴露 `electronAPI.readFileByPath` / `getPathForFile`）
- **渲染页面**：`speaker.html`（结构）+ `styles.css`（主题与样式）+ `js/reader-core.js`（解析/章节/搜索）、`js/speech.js`（长句切分与错误分类）、`js/ui.js`（交互）
- **书架存储**：localStorage（key: `txt_reader_books_v1`），Electron 下持久化于 `~/Library/Application Support/ebook-reader/`
  - 记录字段：`name`（主键）、`enc`、`page`、`idx`（阅读位置）、`total`、`path`（绝对路径）、`times`、`lastRead`
- **防节流**：`webPreferences.backgroundThrottling = false`，确保窗口隐藏后语音朗读不被 Chromium 中断
- **库引用**：`lib/`（pdf/epub/jszip）通过相对路径引用，Electron 与浏览器行为一致，无需改动

## 故障排查

| 问题 | 解决 |
|------|------|
| 全局快捷键无效 | 检查是否与其他应用冲突；macOS 需在"系统设置 → 隐私与安全性 → 辅助功能"中授权 |
| 窗口关闭后语音停止 | 已通过 `backgroundThrottling: false` 解决，若仍出现请检查 macOS 电池设置中的"App Nap" |
| 打包时报签名错误 | 确保 `package.json` 中 `"identity": null`（自用跳过签名） |
| 其他 Mac 打不开 | 未签名应用需右键 → 打开；或自行配置 Apple Developer 签名 |

已损坏处理：
xattr -dr com.apple.quarantine "/Applications/电子书朗读.app"