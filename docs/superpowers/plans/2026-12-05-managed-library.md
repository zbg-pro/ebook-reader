# 托管书库与公版抓取 实施计划

> **状态（2026-12-05 更新）**：在线下载 / 公版抓取（Task 5–9）已按用户要求废弃，本计划仅实施托管书库与本地导入。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 书架改为应用托管书库（点击直开），支持文件夹导入、公版源抓取、单页网页提取与多页合并。

**Architecture:** 主进程新增 `library.js`（复制入库、SHA-1 去重、`library.json` 原子索引、网络抓取区）；preload 暴露 `library.*` 与 `net.fetchPage`；渲染进程书架只读托管索引，旧 localStorage 备份后忽略。抓取逻辑分两处：授权源批量抓取放在 `scripts/fetch` CLI，任意网页只做当前页提取 + 手动翻页 + 合并。

**Tech Stack:** Electron 41、Node 20 内置 `fetch`/`crypto`/`fs`、原生 HTML/CSS/JS、`node:test`（无新依赖）。

**Spec:** `docs/superpowers/specs/2026-12-05-managed-library-design.md`

## Global Constraints

- 书库：`app.getPath('userData')/books`；索引：`app.getPath('userData')/library.json`；网络区：`~/data/ebook-net`。**任何数据都不写进 `.app` 包内**。
- 导入默认复制；单文件上限 200MB，超限跳过并报告。
- 按内容 SHA-1 去重；同名不同内容保留两条。
- 旧 `localStorage` key `txt_reader_books_v1` 备份为 `txt_reader_books_v1_backup` 后删除，不再读取。
- **不做任意站点的通用自动翻页**；自动翻页仅限 Gutendex / Wikisource / ctext。
- 抓取限速 1 请求/秒；只允许 http/https；不绕登录/付费/验证码/robots。
- 经典 `<script>`，无构建步骤；主进程 CommonJS；CLI 只用 Node 20 内置模块。
- 每个任务结束跑 `npm test` 与 `node --check`。

## Review Focus

1. **重复导入同一文件**——用户期望：只保留一份副本、一条记录，不重复占空间。
2. **同名不同内容的两本书**——用户期望：两条记录都在，互不覆盖。
3. **导入后删掉原文件**——用户期望：书架仍能打开，不退回文件选择框。
4. **`library.json` 损坏或半写**——用户期望：备份后重建，应用不崩、不丢光整个书架。
5. **网页没有正文**（登录页/纯图片页）——用户期望：明确提示"未提取到正文"，不保存空文件。

---

### Task 1: 主进程书库核心（纯 Node，可测试）

**Files:**
- Create: `library.js`
- Create: `tests/library.test.js`

**Interfaces:**
- Consumes: `node:fs/promises`、`node:crypto`、`node:path`。
- Produces: `createLibrary({ baseDir, netDir })`，返回：
  - `ensure(): Promise<void>`
  - `importFile(srcPath, meta?): Promise<{ok, book?, error?, deduped?}>`
  - `importFolder(dir): Promise<{imported, skipped, failed, books}>`
  - `list(): Promise<Book[]>`
  - `readBook(id): Promise<{ok, name?, data?: Buffer, error?}>`
  - `remove(id, deleteFile=true): Promise<{ok}>`
  - `updateProgress(id, idx, total): Promise<{ok}>`
  - `savePage({url, title, text}): Promise<{ok, book?, error?}>`
  - `importNetDir(): Promise<{imported, skipped, failed, books}>`
  - `Book = {id, file, name, format, source, sourceUrl, license, size, addedAt, lastRead, idx, total}`

- [ ] **Step 1: 写失败测试**

`tests/library.test.js`（用 `fs.mkdtemp` 建临时目录）：

```js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLibrary } = require('../library.js');

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eb-lib-'));
  const lib = createLibrary({ baseDir: root, netDir: path.join(root, 'net') });
  await lib.ensure();
  return { root, lib };
}

test('导入后按 sha1 复制并生成记录', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '第一句。第二句。');
  const r = await lib.importFile(src);
  assert.ok(r.ok);
  assert.strictEqual(r.book.name, 'a.txt');
  assert.strictEqual(r.book.format, 'txt');
  const copy = path.join(root, r.book.file);
  assert.strictEqual(await fs.readFile(copy, 'utf8'), '第一句。第二句。');
  assert.strictEqual((await lib.list()).length, 1);
});

test('重复导入同一文件只保留一条记录', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '一样的内容。');
  await lib.importFile(src);
  const again = await lib.importFile(src);
  assert.strictEqual(again.deduped, true);
  assert.strictEqual((await lib.list()).length, 1);
});

test('同名不同内容保留两条且互不覆盖', async () => {
  const { root, lib } = await setup();
  const d1 = path.join(root, 'd1'); const d2 = path.join(root, 'd2');
  await fs.mkdir(d1); await fs.mkdir(d2);
  await fs.writeFile(path.join(d1, 'book.txt'), '甲。');
  await fs.writeFile(path.join(d2, 'book.txt'), '乙。');
  await lib.importFile(path.join(d1, 'book.txt'));
  await lib.importFile(path.join(d2, 'book.txt'));
  const books = await lib.list();
  assert.strictEqual(books.length, 2);
  assert.notStrictEqual(books[0].id, books[1].id);
});

test('导入后删除原文件仍能读取副本', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '副本内容。');
  const { book } = await lib.importFile(src);
  await fs.unlink(src);
  const got = await lib.readBook(book.id);
  assert.ok(got.ok);
  assert.strictEqual(got.data.toString('utf8'), '副本内容。');
});

test('索引损坏时备份并重建', async () => {
  const { root, lib } = await setup();
  await fs.writeFile(path.join(root, 'library.json'), '{坏掉的');
  const books = await lib.list();
  assert.deepStrictEqual(books, []);
  const files = await fs.readdir(root);
  assert.ok(files.some(f => f.startsWith('library.json.corrupt-')));
});

test('超过 200MB 的文件被跳过', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'big.txt');
  await fs.writeFile(src, 'x');
  const r = await lib.importFile(src, { maxBytes: 0 });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /大|limit|size/i);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/library.test.js`
Expected: FAIL（`createLibrary is not a function`）

- [ ] **Step 3: 实现 `library.js`**

要点：

- `baseDir/books` 与索引目录在 `ensure()` 里 `mkdir -p`。
- `sha1File` 用流式 hash。
- `importFile`：校验扩展名（`.txt/.epub/.pdf`）、`stat.size <= maxBytes`（默认 200MB）、复制到 `books/<sha1><ext>`（已存在则跳过复制）、按 `id` upsert（保留已有 `idx/total/lastRead`）。
- `readIndex`：JSON 解析失败时把原文件 rename 成 `library.json.corrupt-<ts>`，返回空库。
- `writeIndex`：写 `library.json.tmp` 后 `rename`。
- `importFolder`：递归（`fs.readdir({withFileTypes:true})`），逐文件 `importFile`，汇总失败原因。
- `savePage`：`slug = 安全化(title) + '-' + Date.now()`，写 `netDir/url/<slug>/book.txt` 与 `meta.json`，再 `importFile(txt, {source:'url', sourceUrl:url, name:title})`。
- `importNetDir`：递归找 `netDir/**/book.txt`，读同目录 `meta.json` 补 `source/sourceUrl/license`，逐个导入。
- 不引入任何依赖。

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: 既有 22 个 + 新增 6 个全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add library.js tests/library.test.js
git commit -m "feat(library): 托管书库核心与索引"
```

---

### Task 2: 主进程接线与 preload API

**Files:**
- Modify: `main.js`
- Modify: `preload.js`

**Interfaces:**
- Consumes: Task 1 的 `createLibrary`。
- Produces:
  - IPC：`library:list`、`library:import-file`、`library:import-folder`、`library:open`、`library:remove`、`library:progress`、`library:save-page`、`library:import-net`、`net:fetch-page`
  - `window.electronAPI.library.{list, importFile, importFolder, open, remove, updateProgress, savePage, importNet}`
  - `window.electronAPI.net.fetchPage(url)`

- [ ] **Step 1: 主进程初始化**

在 `main.js` 顶部：

```js
const { createLibrary } = require('./library');
const { dialog, shell } = require('electron');

let library = null;
function getLibrary() {
  if (!library) {
    library = createLibrary({
      baseDir: app.getPath('userData'),
      netDir: path.join(app.getPath('home'), 'data', 'ebook-net')
    });
  }
  return library;
}
```

`app.whenReady()` 里先 `await getLibrary().ensure()` 再建窗口。

- [ ] **Step 2: IPC 处理器**

```js
ipcMain.handle('library:list', () => getLibrary().list());
ipcMain.handle('library:import-file', (e, p) => getLibrary().importFile(p));
ipcMain.handle('library:import-folder', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'canceled' };
  return getLibrary().importFolder(r.filePaths[0]);
});
ipcMain.handle('library:open', (e, id) => getLibrary().readBook(id));
ipcMain.handle('library:remove', (e, id) => getLibrary().remove(id));
ipcMain.handle('library:progress', (e, id, idx, total) => getLibrary().updateProgress(id, idx, total));
ipcMain.handle('library:save-page', (e, payload) => getLibrary().savePage(payload));
ipcMain.handle('library:import-net', () => getLibrary().importNetDir());
ipcMain.handle('net:fetch-page', async (e, url) => {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) return { ok: false, error: 'only http(s)' };
  const resp = await fetch(u, {
    headers: { 'User-Agent': 'ebook-reader/1.0' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  });
  const html = await resp.text();
  return { ok: true, html: html.slice(0, 5 * 1024 * 1024), finalUrl: resp.url };
});
```

- [ ] **Step 3: preload 暴露**

```js
contextBridge.exposeInMainWorld('electronAPI', {
  ...existing,
  library: {
    list: () => ipcRenderer.invoke('library:list'),
    importFile: (p) => ipcRenderer.invoke('library:import-file', p),
    importFolder: () => ipcRenderer.invoke('library:import-folder'),
    open: (id) => ipcRenderer.invoke('library:open', id),
    remove: (id) => ipcRenderer.invoke('library:remove', id),
    updateProgress: (id, idx, total) => ipcRenderer.invoke('library:progress', id, idx, total),
    savePage: (payload) => ipcRenderer.invoke('library:save-page', payload),
    importNet: () => ipcRenderer.invoke('library:import-net')
  },
  net: { fetchPage: (url) => ipcRenderer.invoke('net:fetch-page', url) }
});
```

- [ ] **Step 4: 语法检查与冒烟**

Run: `node --check main.js && node --check preload.js && node --check library.js`
Expected: 无输出；`npm start` 启动后 DevTools 里 `electronAPI.library.list()` 返回 `[]`。

- [ ] **Step 5: 提交**

```bash
git add main.js preload.js
git commit -m "feat(main): 书库与网页抓取 IPC"
```

---

### Task 3: 书架切换到托管书库（点击直开 + 导入）

**Files:**
- Modify: `js/ui.js`
- Modify: `speaker.html`

**Interfaces:**
- Consumes: `electronAPI.library.*`。
- Produces: `refreshLibrary()`、`renderBookshelf()`、`openLibraryBook(id)`、`importCurrentFile(path)`；全局 `currentBookId`。

- [ ] **Step 1: 书架数据源替换**

删除 `getBooks/saveBooks/upsertBook/touchBook/openBookFromPath/pendingResumeName/tryResume` 对 `localStorage` 的依赖，改为：

```js
let libraryBooks = [];
let currentBookId = '';
async function refreshLibrary(){
  if(!window.electronAPI||!electronAPI.library)return;
  libraryBooks = await electronAPI.library.list();
}
```

`showBookshelf()` 渲染 `libraryBooks`（名称、格式、进度、删除）。进度 = `idx/total`。

- [ ] **Step 2: 打开与进度**

```js
async function openLibraryBook(id){
  const res = await electronAPI.library.open(id);
  if(!res||!res.ok){showStatus('⚠️ 书库里找不到这个文件');return}
  currentBookId = id;
  const file = new File([res.data], res.name, {type:''});
  await handleFile(file);
  const b = libraryBooks.find(x=>x.id===id);
  if(b && sentences.length){
    currentIdx = EB.core.clampIndex(b.idx||0, sentences.length);
    renderPage(Math.floor(currentIdx/PAGESIZE), true);
    renderCurrentHighlight();
    scrollToSentence(currentIdx);
    updateProgress();
    showStatus('↩️ 已恢复到第 '+currentIdx+' 句');
  }
}
```

删除 `openBookFromPath` 与 `b.path` 分支；点击书架只走 `openLibraryBook`。

`handleFile` 内**删除所有 `tryResume` 与 `getBooks().find(...)` 恢复逻辑**（TXT 分支和 EPUB/PDF 分支都有），恢复统一由 `openLibraryBook` 在 `handleFile` 之后完成。

`handleFile` 成功后、恢复位置前设置 `currentBookId`；进度保存改为：

```js
function saveProgress(){
  if(!currentBookId||!window.electronAPI)return;
  electronAPI.library.updateProgress(currentBookId, currentIdx, sentences.length);
}
```

`goPage`、5 秒定时器、`stopSpeak` 前调用 `saveProgress()`。

- [ ] **Step 3: 拖入/选择文件时自动入库**

`handleFile(file)` 开头：

```js
if(window.electronAPI && electronAPI.getPathForFile){
  const p = electronAPI.getPathForFile(file);
  if(p){
    const r = await electronAPI.library.importFile(p);
    if(r && r.ok){ currentBookId = r.book.id; }
  }
}
```

用选择框打开的文件（`File` 有 path）会复制入库；从书库打开的 `File`（合成）不会重复导入。

- [ ] **Step 4: 导入按钮**

`reader-header` 增加：

```html
<button class="btn btn-stop" onclick="importFolder()">📁 导入文件夹</button>
<button class="btn btn-stop" onclick="importNet()">🌐 导入网络书区</button>
```

```js
async function importFolder(){
  const r = await electronAPI.library.importFolder();
  if(!r||r.ok===false){if(r&&r.error!=='canceled')showStatus('⚠️ 导入失败：'+r.error);return}
  await refreshLibrary(); renderBookshelf();
  showStatus('✅ 导入 '+r.imported+' 本，跳过 '+r.skipped+' 本');
}
async function importNet(){
  const r = await electronAPI.library.importNet();
  await refreshLibrary(); renderBookshelf();
  showStatus('✅ 网络书区导入 '+r.imported+' 本');
}
```

- [ ] **Step 5: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 拖入一本书后出现在书架；重启后点击直接进入朗读位置；删除原文件后仍能打开。

- [ ] **Step 6: 提交**

```bash
git add js/ui.js speaker.html
git commit -m "feat(shelf): 书架改为托管书库并支持导入"
```

---

### Task 4: 旧书架备份后移除

**Files:**
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `localStorage`。
- Produces: `migrateLegacyShelf()`；启动时调用一次。

- [ ] **Step 1: 实现清理**

```js
const LEGACY_KEY='txt_reader_books_v1';
const LEGACY_BACKUP='txt_reader_books_v1_backup';
function migrateLegacyShelf(){
  try{
    const old=localStorage.getItem(LEGACY_KEY);
    if(old&&!localStorage.getItem(LEGACY_BACKUP))localStorage.setItem(LEGACY_BACKUP,old);
    localStorage.removeItem(LEGACY_KEY);
  }catch(e){}
}
```

在 `initDisplay()` 之前调用 `migrateLegacyShelf();`。

- [ ] **Step 2: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 首次启动后 DevTools 里 `localStorage.getItem('txt_reader_books_v1')` 为 null，`..._backup` 有旧数据；书架只显示托管书库。

- [ ] **Step 3: 提交**

```bash
git add js/ui.js
git commit -m "feat(shelf): 备份并移除旧书架"
```

---

### Task 5: 网络书区导入（已废弃）

**Files:**
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `electronAPI.library.importNet`。
- Produces: 已有的 `importNet()` 按钮与结果提示。

- [ ] **Step 1: 结果展示**

`importNet()` 增加失败明细：

```js
if(r.failed && r.failed.length){
  showStatus('✅ 导入 '+r.imported+' 本，'+r.failed.length+' 个失败');
  console.warn('import failures', r.failed);
}
```

- [ ] **Step 2: 验证**

Run: 手动在 `~/data/ebook-net/manual/test/book.txt` 写一段文字，`npm start`，点“导入网络书区”。
Expected: 书架出现 `test`，能打开朗读。

- [ ] **Step 3: 提交**

```bash
git add js/ui.js
git commit -m "feat(shelf): 网络书区导入反馈"
```

---

### Task 6: 单页提取与保存（已废弃）

**Files:**
- Modify: `speaker.html`
- Modify: `styles.css`
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `electronAPI.net.fetchPage`、`electronAPI.library.savePage`。
- Produces: `openUrlDialog()`、`fetchUrlPage()`、`extractArticle(html)`、`saveUrlPage()`。

- [ ] **Step 1: 抽取函数**

```js
function extractArticle(html){
  const doc=new DOMParser().parseFromString(html,'text/html');
  doc.querySelectorAll('script,style,nav,header,footer,aside,form,noscript').forEach(n=>n.remove());
  const candidates=[...doc.querySelectorAll('article,main,div,section')];
  let best=null,bestScore=0;
  for(const c of candidates){
    const ps=[...c.querySelectorAll('p')];
    const score=ps.reduce((s,p)=>s+p.textContent.trim().length,0);
    if(score>bestScore){bestScore=score;best=c}
  }
  const ps=best?[...best.querySelectorAll('p')]:[...doc.querySelectorAll('p')];
  return ps.map(p=>p.textContent.trim()).filter(Boolean);
}
```

返回 `string[]` 段落；少于 3 段则视为“未提取到正文”。

- [ ] **Step 2: 弹窗与保存**

弹窗字段：URL、标题、正文预览（textarea）、`我确认有权保存此内容` 勾选、抓取/保存按钮。

```js
async function fetchUrlPage(){
  const url=$('urlInput').value.trim();
  const res=await electronAPI.net.fetchPage(url);
  if(!res||!res.ok){showStatus('⚠️ 抓取失败：'+(res&&res.error));return}
  const paras=extractArticle(res.html);
  if(paras.length<3){showStatus('⚠️ 未提取到正文，请换一个页面或手动粘贴');return}
  $('urlTitle').value=...; $('urlPreview').value=paras.join('\n\n');
}
async function saveUrlPage(){
  if(!$('urlAck').checked){showStatus('⚠️ 请先确认有权保存该内容');return}
  const res=await electronAPI.library.savePage({url:$('urlInput').value.trim(),title:$('urlTitle').value.trim(),text:$('urlPreview').value});
  if(!res.ok){showStatus('⚠️ 保存失败：'+res.error);return}
  await refreshLibrary(); renderBookshelf(); closeUrlDialog();
  showStatus('✅ 已保存并入库：'+res.book.name);
}
```

- [ ] **Step 3: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 抓一个普通文章页能出预览；登录页/纯图片页提示“未提取到正文”；保存后书架出现。

- [ ] **Step 4: 提交**

```bash
git add speaker.html styles.css js/ui.js
git commit -m "feat(web): 单页提取与保存入库"
```

---

### Task 7: 合并多页（CLI + 纯函数）（已废弃）

**Files:**
- Create: `scripts/fetch/lib.js`
- Create: `scripts/fetch/cli.js`
- Create: `tests/fetch.test.js`
- Modify: `package.json`

**Interfaces:**
- Produces:
  - `slugify(title: string): string`
  - `naturalSort(names: string[]): string[]`
  - `mergeTexts(texts: string[]): string`
  - `npm run fetch -- merge <dir>`

- [ ] **Step 1: 写失败测试**

```js
const test = require('node:test');
const assert = require('node:assert');
const { slugify, naturalSort, mergeTexts } = require('../scripts/fetch/lib.js');

test('slugify 去掉路径与危险字符', () => {
  assert.strictEqual(slugify('第一章/开端?'), '第一章-开端');
  assert.strictEqual(slugify('  '), 'untitled');
});

test('naturalSort 按数字顺序而非字典序', () => {
  assert.deepStrictEqual(naturalSort(['p10.txt','p2.txt','p1.txt']), ['p1.txt','p2.txt','p10.txt']);
});

test('mergeTexts 去首尾空白并用空行连接', () => {
  assert.strictEqual(mergeTexts(['  甲。 ','乙。']), '甲。\n\n乙。');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/fetch.test.js`
Expected: FAIL（`Cannot find module '../scripts/fetch/lib.js'`）

- [ ] **Step 3: 实现**

- `slugify`：`replace(/[\\/:*?"<>|]/g,'-')`、压缩空白、空则 `untitled`。
- `naturalSort`：`localeCompare(b, undefined, {numeric:true})`。
- `mergeTexts`：`map(t=>t.trim()).filter(Boolean).join('\n\n')`。
- `cli.js` 的 `merge`：读 `<dir>/pages/*.txt` 或 `<dir>/*.txt`，`naturalSort` 后合并，写 `<dir>/book.txt`。
- `package.json` 加 `"fetch": "node scripts/fetch/cli.js"`。

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add scripts/fetch/lib.js scripts/fetch/cli.js tests/fetch.test.js package.json
git commit -m "feat(fetch): 合并多页与 CLI 骨架"
```

---

### Task 8: 公版源适配器（Gutendex + Wikisource）（已废弃）

**Files:**
- Create: `scripts/fetch/http.js`
- Create: `scripts/fetch/sources/gutendex.js`
- Create: `scripts/fetch/sources/wikisource.js`
- Modify: `scripts/fetch/cli.js`

**Interfaces:**
- Produces:
  - `fetchJson(url)` / `fetchText(url)`（1 req/s 限速、UA、15s 超时）
  - `gutendexSearch({lang, query, limit})`、`gutendexDownload(id)`
  - `wikisourceSearch({lang, query})`、`wikisourceDownload(title, lang)`
  - `scripts/fetch/sources/index.js` 统一导出：`searchBooks({source, query, lang})`、`previewBook({source, id})`、`downloadBook({source, id})`
  - `npm run fetch -- gutenberg --search "红楼梦" --lang zh --list`
  - `npm run fetch -- gutenberg --pick 12345`
  - `npm run fetch -- wikisource --page 红楼梦 --lang zh`

- [ ] **Step 1: 限速与请求**

`http.js`：模块级 `lastAt`，每次请求前等到距上次 ≥1000ms；`fetch` 带 `User-Agent: ebook-reader/1.0`；非 2xx 抛错。

- [ ] **Step 2: Gutendex**

- 搜索：`https://gutendex.com/books?languages=<lang>&search=<q>&page=<n>`。
- 下载：取 `formats['text/plain; charset=utf-8']` 或任一 `text/plain`，写 `~/data/ebook-net/gutenberg/<id>-<slug>/book.txt`。
- `meta.json`：`{source:'gutenberg', sourceUrl, license:'Public Domain', fetchedAt}`。

- [ ] **Step 3: Wikisource**

- `https://<lang>.wikisource.org/w/api.php?action=parse&page=<title>&prop=text&format=json&formatversion=2`。
- 从 `parse.text` 去标签取纯文本（正则去 `<script/style>`、块级标签转换行）。
- 写 `~/data/ebook-net/wikisource/<slug>/book.txt` + `meta.json`（`license: 'Public Domain / CC'`）。

- [ ] **Step 4: 手工验证（只读、少量）**

Run: `npm run fetch -- gutenberg --lang zh --limit 3`
Expected: `~/data/ebook-net/gutenberg/` 下出现 3 个目录，`book.txt` 有正文，`meta.json` 有来源。

Run: `npm run fetch -- wikisource --page 论语 --lang zh`
Expected: 生成对应目录与正文。

- [ ] **Step 5: 提交**

```bash
git add scripts/fetch package.json
git commit -m "feat(fetch): Gutendex 与 Wikisource 适配器"
```

---

### Task 9: 公版书搜索、预览与下载 UI（已废弃）

**Files:**
- Modify: `speaker.html`
- Modify: `styles.css`
- Modify: `js/ui.js`
- Modify: `main.js`
- Modify: `preload.js`

**Interfaces:**
- Consumes: `scripts/fetch/sources/gutendex.js`、`wikisource.js` 的 `search` / `download` 函数；`library.savePage` 同类的入库能力。
- Produces:
  - `net:search-books` → `{ok, results:[{id,title,author,lang,downloads}]}`
  - `net:preview-book` → `{ok, text}`（最多 2000 字）
  - `net:download-book` → `{ok, book}`
  - `openBookSearch()`、`runBookSearch()`、`previewBook(id)`、`downloadBook(id)`

- [ ] **Step 1: 主进程暴露搜索/预览/下载**

`main.js`：

```js
ipcMain.handle('net:search-books', (e, {source, query, lang}) => searchBooks({source, query, lang}));
ipcMain.handle('net:preview-book', (e, {source, id}) => previewBook({source, id}));
ipcMain.handle('net:download-book', async (e, {source, id}) => {
  const r = await downloadBook({source, id});      // 写 ~/data/ebook-net/<source>/<slug>/
  const imp = await getLibrary().importFile(r.path, {
    name: r.title, source, sourceUrl: r.url, license: r.license
  });
  return imp;
});
```

- [ ] **Step 2: 搜索弹窗**

`speaker.html` 增加 `#bookSearchDialog`：源下拉、关键词、语言、搜索按钮、结果容器 `#bookResults`。
结果行显示 `书名 · 作者 · 语言 · 下载量`，右侧两个按钮 `预览` / `下载`。

- [ ] **Step 3: 逻辑**

```js
async function runBookSearch(){
  const r = await electronAPI.net.searchBooks({source:$('srcSelect').value, query:$('bookQuery').value.trim(), lang:$('bookLang').value});
  renderBookResults(r.results||[]);
}
async function previewBook(id){
  const r = await electronAPI.net.previewBook({source:$('srcSelect').value, id});
  if(!r.ok){showStatus('⚠️ 预览失败：'+r.error);return}
  $('bookPreview').value = r.text;
}
async function downloadBook(id){
  const r = await electronAPI.net.downloadBook({source:$('srcSelect').value, id});
  if(!r.ok){showStatus('⚠️ 下载失败：'+r.error);return}
  await refreshLibrary(); renderBookshelf();
  showStatus('✅ 已入库：'+r.book.name);
}
```

- [ ] **Step 4: 验证**

Run: `npm test && node --check js/ui.js && node --check main.js && npm start`
Expected: 搜 “红楼梦” 出结果；预览显示正文；下载后书架出现；重复下载不产生第二条记录（SHA-1 去重）。

- [ ] **Step 5: 提交**

```bash
git add speaker.html styles.css js/ui.js main.js preload.js
git commit -m "feat(book-search): 公版书搜索、预览与下载"
```

---

### Task 10: 文档

**Files:**
- Modify: `BUILD.md`

**Interfaces:**
- Consumes: 无。
- Produces: 书库、备份、抓取边界的说明。

- [ ] **Step 1: 补文档**

增加：

- 书库位置：`~/Library/Application Support/ebook-reader/books`，索引 `library.json`；
- 旧书架：备份为 `txt_reader_books_v1_backup` 后删除；
- 网络区：`~/data/ebook-net`，`npm run fetch -- ...` 用法（`--list` / `--pick` 两步）；
- 应用内“公版书”搜索、预览、下载的入口；
- 抓取边界：自动翻页仅限 Gutendex/Wikisource/ctext，任意网页只做单页提取 + 手动翻页 + 合并；
- 单文件 200MB 上限。

- [ ] **Step 2: 提交**

```bash
git add BUILD.md
git commit -m "docs: 书库与抓取说明"
```
