# 电子书朗读器（ebook-reader）

基于 Electron 的本地电子书朗读桌面应用。导入 TXT / EPUB / PDF 后，用系统语音逐句朗读，支持托盘驻留、全局快捷键、目录、搜索和多套阅读主题。

> 只读取你本地的文件，不提供在线书源、付费内容抓取或 DRM 绕过。

## 功能

- **三种格式**：TXT（UTF-8 / GBK / GB18030 / Big5 / UTF-16 自动识别）、EPUB、PDF
- **托管书库**：导入时按内容 SHA-1 复制到应用数据目录；书架点击直接打开，原文件移动/删除不影响
- **朗读**：系统语音逐句朗读；长句自动切分（≤90 字）；播放 / 暂停 / 停止；点句跳转
- **目录与搜索**：EPUB 原生目录、PDF outline、TXT 章节正则；全书关键词搜索
- **阅读体验**：深色 / 浅色 / 护眼三套主题；字号、行距、正文宽度可调
- **托盘 + 快捷键**：关闭窗口驻留菜单栏；`Cmd/Ctrl + Shift + P` 播放/暂停
- **稳定性**：启动唤醒系统 TTS、朗读看门狗（卡住自动重试或跳过）、播放期间阻止系统挂起、进度自动保存

## 环境要求

- macOS（Apple Silicon / Intel）
- Node.js ≥ 18（建议 20+）
- npm

## 快速开始

```bash
git clone https://github.com/zbg-pro/ebook-reader.git
cd ebook-reader
npm install
npm start
```

## 使用

1. 拖入 TXT / EPUB / PDF，或点「📁 导入文件夹」
2. 文件会复制进托管书库；书架点击直接打开
3. 点句子跳转；顶部控制播放/暂停/停止；`Cmd/Ctrl + Shift + P` 全局暂停/继续
4. 「☰ 目录」跳章节，「🔍 搜索」全书检索，「Aa」调主题 / 字号 / 行距 / 宽度

### 数据位置

| 内容 | 路径 |
|------|------|
| 书库副本 | `~/Library/Application Support/ebook-reader/books/` |
| 书库索引 | `~/Library/Application Support/ebook-reader/library.json` |

旧书架（localStorage `txt_reader_books_v1`）首次启动会备份为 `txt_reader_books_v1_backup` 后移除，需要重新导入旧书。

## 打包

```bash
npm run dist   # dmg + zip
npm run pack   # 仅 .app
```

产物在 `dist/`。应用未签名，分发给别人时的放行方式见 [BUILD.md](BUILD.md)。

## 测试

```bash
npm test
```

使用 Node 内置 `node:test`，覆盖分句、TXT/EPUB/PDF 章节模型、搜索、长句切分、书库去重、索引损坏重建等纯逻辑。

## 项目结构

```
main.js            主进程：窗口、托盘、快捷键、书库与电源 IPC
preload.js         contextBridge：electronAPI.library / power
library.js         托管书库：SHA-1 去重、复制入库、原子索引、损坏重建
speaker.html       界面结构
styles.css         主题与样式
js/reader-core.js  解析、章节、分句、搜索（可在 Node 中单独测试）
js/speech.js       长句切分与朗读错误分类
js/ui.js           交互：书架、朗读、目录、搜索、设置
tests/             node:test 测试
BUILD.md           打包与分发说明
```

## 说明

- 只读取本地文件；不包含在线书源、付费内容抓取或 DRM 绕过。
- 语音使用系统本地 TTS，离线可用，不包含 Google / 微软的云端音色。
- 未签名应用首次打开可能被 macOS Gatekeeper 拦截，处理方式见 [BUILD.md](BUILD.md)。

## License

个人项目，未指定开源许可证。
