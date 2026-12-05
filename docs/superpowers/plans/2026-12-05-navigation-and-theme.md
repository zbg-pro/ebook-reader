# 章节导航、搜索、主题与字号 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给电子书朗读器加上目录、全书搜索、三套主题、字号/行距/宽度调节，并修掉长句朗读截断。

**Architecture:** 把单文件 `speaker.html` 拆成 `styles.css` + `js/reader-core.js`（纯函数：分句、章节、搜索）+ `js/speech.js`（朗读队列与长句切分）+ `js/ui.js`（DOM 与交互），全部用经典 `<script>` 顺序加载。解析层新增"章节 → 句子"两级模型，但**不改变现有分句规则和句子下标**，保证旧书架的阅读位置不漂移。

**Tech Stack:** Electron 41、原生 HTML/CSS/JS（无构建）、epub.js、pdf.js、Web Speech API、`node:test`（仅开发期测试，无运行时依赖）。

**Spec:** `docs/superpowers/specs/2026-12-05-navigation-and-theme-design.md`

## Global Constraints

- 页面以 `file://` 加载，**禁止 ES module**；只用经典 `<script>`，顺序固定：`reader-core.js` → `speech.js` → `ui.js`。
- 不引入任何运行时依赖或构建步骤；测试只用 Node 20 内置 `node:test`。
- **分句规则逐字不变**：边界字符仅 `。！？!?；;\n`；不新增 `…`；解析期不做长句切分。同一本书的 `sentences` 下标必须与现版本一致。
- `main.js`、`preload.js` 不改；必须保留 `window.toggleSpeak`（`main.js` 通过 `executeJavaScript` 调用）。
- 持久化只用 `localStorage`，key 固定：`eb_theme`、`eb_typography`、`eb_voice`、`txt_reader_books_v1`。
- 界面文案使用简体中文；目标平台 macOS，窗口默认 1100×800。
- 每个任务结束前对所有 JS 执行 `node --check`，并确保 `npm test` 全绿。

## Review Focus

1. **没有任何标题的 TXT**（整本没有"第X章"）——用户期望：能正常读，目录为空但不报错、不把整本书变成一条目录。
2. **EPUB 的 toc href 带 `#anchor`、大小写或路径不一致**——用户期望：章节标题仍能对到正确的 spine 项，而不是全部退化成"无章节"。
3. **搜索词含正则元字符**（`.*`、`[`、`(`）——用户期望：按字面匹配，不抛异常、不误命中。
4. **单句超过 180 字**（整段无标点）——用户期望：朗读不被截断，且切出来的段拼回去与原文完全一致。
5. **空文件 / 纯空白 TXT**——用户期望：不崩，句子数为 0，播放按钮不会卡死。

---

### Task 1: 拆分骨架（行为不变）

**Files:**
- Create: `styles.css`
- Create: `js/ui.js`
- Modify: `speaker.html`
- Modify: `package.json`
- Create: `tests/structure.test.js`

**Interfaces:**
- Consumes: 现有 `speaker.html` 的内联 `<style>` 与 `<script>`。
- Produces: `styles.css`（原样搬迁的样式）、`js/ui.js`（原样搬迁的脚本，函数仍是全局，`onclick` 仍可用）、`npm test` 脚本。

- [ ] **Step 1: 写结构测试**

`tests/structure.test.js`：

```js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'speaker.html'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('样式外链且不再有内联 style 块', () => {
  assert.match(html, /<link[^>]+href="styles\.css"/);
  assert.doesNotMatch(html, /<style[\s>]/);
});

test('脚本按 core → speech → ui 顺序加载', () => {
  const iCore = html.indexOf('js/reader-core.js');
  const iSpeech = html.indexOf('js/speech.js');
  const iUi = html.indexOf('js/ui.js');
  assert.ok(iCore > -1 && iSpeech > iCore && iUi > iSpeech);
});

test('打包白名单包含新资源', () => {
  assert.ok(pkg.build.files.includes('styles.css'));
  assert.ok(pkg.build.files.includes('js/**/*'));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/structure.test.js`
Expected: FAIL（找不到 `styles.css` 链接 / 仍存在 `<style>`）

- [ ] **Step 3: 搬迁样式与脚本**

1. 把 `speaker.html` 里 `<style>…</style>` 的全部内容原样剪切到 `styles.css`（不加不减）。
2. 把 `<body>` 末尾那个大 `<script>…</script>` 的内容原样剪切到 `js/ui.js`。
3. `speaker.html` 头部改为：

```html
<link rel="stylesheet" href="styles.css">
<!-- 顺序不能反 -->
<script src="./lib/jszip.min.js"></script>
<script src="./lib/epub.min.js"></script>
<script src="./lib/pdf.min.js"></script>
<script>pdfjsLib = window['pdfjs-dist/build/pdf']; pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.js';</script>
```

4. `</body>` 前加：

```html
<script src="js/reader-core.js"></script>
<script src="js/speech.js"></script>
<script src="js/ui.js"></script>
```

5. 先创建两个占位文件，保证脚本不 404：

```js
// js/reader-core.js
(function (root) { root.EB = root.EB || {}; root.EB.core = {}; })(typeof window !== 'undefined' ? window : globalThis);
```

```js
// js/speech.js
(function (root) { root.EB = root.EB || {}; root.EB.speech = {}; })(typeof window !== 'undefined' ? window : globalThis);
```

6. `package.json`：`build.files` 改为 `["main.js","preload.js","speaker.html","styles.css","js/**/*","lib/**/*"]`；`scripts` 加 `"test": "node --test tests/"`。

- [ ] **Step 4: 跑测试与语法检查**

Run: `npm test && node --check js/ui.js && node --check js/reader-core.js && node --check js/speech.js`
Expected: 3 个结构测试 PASS，语法检查无输出。

- [ ] **Step 5: 手工冒烟**

Run: `npm start`
Expected: 界面与拆分前完全一致；拖入一个 TXT 能朗读；书架能恢复。（无法操作 GUI 时由用户在下一步前确认。）

- [ ] **Step 6: 提交**

```bash
git add speaker.html styles.css js/ package.json tests/structure.test.js
git commit -m "refactor: 拆分 speaker.html 为 styles.css + js/ui.js"
```

---

### Task 2: core 分句与 TXT 章节（纯函数 + 测试）

**Files:**
- Modify: `js/reader-core.js`
- Create/Modify: `tests/core.test.js`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `EB.core.splitSentences(text: string): string[]`
  - `EB.core.detectTxtHeadings(lines: string[]): {title: string, lineIndex: number}[]`
  - `EB.core.buildTxtBook(text: string): {sentences: string[], sentenceChapter: Int32Array, chapters: {title: string, level: number, startIdx: number}[], totalSentences: number}`

- [ ] **Step 1: 写失败测试**

`tests/core.test.js`：

```js
const test = require('node:test');
const assert = require('node:assert');
const core = require('../js/reader-core.js');

test('分句规则与现版本一致', () => {
  assert.deepStrictEqual(
    core.splitSentences('第一句。第二句！第三句？\n第四行;尾'),
    ['第一句。', '第二句！', '第三句？', '第四行;', '尾']
  );
});

test('空文本与纯空白返回空数组', () => {
  assert.deepStrictEqual(core.splitSentences(''), []);
  assert.deepStrictEqual(core.splitSentences('  \n\n\t '), []);
});

test('识别中文与英文标题行，过长行不算', () => {
  const lines = ['第一章 初见', '正文一。', 'Chapter 2 Rise', '第二章', '这一行因为总长度超过四十个字所以不能算标题应该被当成正文处理掉'];
  assert.deepStrictEqual(
    core.detectTxtHeadings(lines).map(h => h.lineIndex),
    [0, 2, 3]
  );
});

test('无标题 TXT：目录为空且 sentenceChapter 全为 -1', () => {
  const book = core.buildTxtBook('只有正文。没有标题。');
  assert.deepStrictEqual(book.chapters, []);
  assert.strictEqual(book.sentences.length, 2);
  assert.deepStrictEqual(Array.from(book.sentenceChapter), [-1, -1]);
});

test('≥3 个标题时生成前言与章节锚点', () => {
  const text = '开头的话。\n第一章 甲\n甲文。\n第二章 乙\n乙文。\n第三章 丙\n丙文。';
  const book = core.buildTxtBook(text);
  assert.deepStrictEqual(book.chapters.map(c => c.title), ['前言', '第一章 甲', '第二章 乙', '第三章 丙']);
  assert.strictEqual(book.chapters[0].startIdx, 0);
  assert.strictEqual(book.sentences[book.chapters[1].startIdx], '第一章 甲');
  assert.strictEqual(book.sentenceChapter[0], 0);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/core.test.js`
Expected: FAIL（`splitSentences is not a function`）

- [ ] **Step 3: 实现**

`js/reader-core.js` 用 UMD 守卫，Node 里 `module.exports`，浏览器里挂 `window.EB.core`：

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.EB = root.EB || {}; root.EB.core = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const SPLIT_CHARS = '。！？!?；;\n';
  // 与旧实现逐字一致：先规范化换行，再按 SPLIT_CHARS 累积切分，丢弃空段
  function splitSentences(text) { /* 旧代码原样搬迁 */ }
  function detectTxtHeadings(lines) { /* 见 spec §6.3 四条正则，行 trim 后长度 > 40 不算 */ }
  function buildTxtBook(text) { /* <3 标题：单块无 title；否则 前言 + 每标题一块；标题行保留在正文里 */ }
  return { splitSentences, detectTxtHeadings, buildTxtBook };
});
```

要点：`buildTxtBook` 把标题行本身保留在正文块内（朗读时会读出章节名，与现行为一致）；`sentenceChapter` 用普通数组构建后 `Int32Array.from(...)`。

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add js/reader-core.js tests/core.test.js
git commit -m "feat(core): 分句与 TXT 章节识别"
```

---

### Task 3: core 章节映射与搜索

**Files:**
- Modify: `js/reader-core.js`
- Modify: `tests/core.test.js`

**Interfaces:**
- Consumes: Task 2 的 `splitSentences`。
- Produces:
  - `flattenToc(nodes, depth=0): {label, href, level}[]`
  - `matchTocToSpine(spineHrefs: string[], tocFlat): {label, level, spineIndex}[]`
  - `flattenOutline(outline, depth=0): {title, dest, level}[]`
  - `mapPdfOutline(pdfDoc, outlineFlat): Promise<{title, level, pageIndex}[]>`
  - `buildEpubBook(spineTexts: string[], tocMapped): BookParts`
  - `buildPdfBook(pageTexts: string[], outlineMapped): BookParts`
  - `searchSentences(sentences, sentenceChapter, chapters, bookName, query, limit=200): {idx, chapterTitle, snippet}[]`
  - `pageOf(idx, pageSize=500): number`
  - `BookParts = {sentences: string[], sentenceChapter: Int32Array, chapters: {title, level, startIdx}[], totalSentences: number}`

- [ ] **Step 1: 写失败测试**

追加到 `tests/core.test.js`：

```js
test('flattenToc 展开层级', () => {
  const flat = core.flattenToc([{ label: 'A', href: 'a.xhtml', subitems: [{ label: 'A1', href: 'a1.xhtml' }] }]);
  assert.deepStrictEqual(flat.map(x => [x.label, x.level]), [['A', 0], ['A1', 1]]);
});

test('toc href 带锚点/大小写不同也能匹配 spine', () => {
  const spine = ['Text/ch01.xhtml', 'Text/ch02.xhtml'];
  const toc = [{ label: '一', href: 'text/CH01.xhtml#top', level: 0 }, { label: '二', href: 'ch02.xhtml', level: 0 }];
  assert.deepStrictEqual(core.matchTocToSpine(spine, toc), [
    { label: '一', level: 0, spineIndex: 0 },
    { label: '二', level: 0, spineIndex: 1 }
  ]);
});

test('未命中 toc 的 spine 内容归入前一章', () => {
  const parts = core.buildEpubBook(['甲。', '乙。', '丙。'], [{ label: '甲', level: 0, spineIndex: 0 }]);
  assert.deepStrictEqual(Array.from(parts.sentenceChapter), [0, 0, 0]);
});

test('buildPdfBook 按页下锚，无 outline 时目录为空', () => {
  const withOutline = core.buildPdfBook(['甲。', '乙。'], [{ title: 'P2', level: 0, pageIndex: 1 }]);
  assert.strictEqual(withOutline.chapters[0].startIdx, 1);
  assert.deepStrictEqual(core.buildPdfBook(['甲。', '乙。'], []).chapters, []);
});

test('mapPdfOutline 解析数组与字符串目标', async () => {
  const pdfDoc = {
    getDestination: async name => (name === 'named' ? [{ num: 3 }] : null),
    getPageIndex: async ref => ref.num
  };
  const out = await core.mapPdfOutline(pdfDoc, [
    { title: '直接', level: 0, dest: [{ num: 1 }] },
    { title: '命名', level: 0, dest: 'named' }
  ]);
  assert.deepStrictEqual(out.map(x => x.pageIndex), [1, 3]);
});

test('搜索：中文、英文、无结果、正则元字符', () => {
  const s = ['你好世界。', 'Hello World.', '代码 .* 示例'];
  const ch = Int32Array.from([-1, -1, -1]);
  assert.strictEqual(core.searchSentences(s, ch, [], '书', '世界').length, 1);
  assert.strictEqual(core.searchSentences(s, ch, [], '书', 'hello')[0].idx, 1);
  assert.deepStrictEqual(core.searchSentences(s, ch, [], '书', '不存在'), []);
  assert.strictEqual(core.searchSentences(s, ch, [], '书', '.*')[0].idx, 2);
  assert.strictEqual(core.searchSentences(s, ch, [], '书', '书', 0).length, 0);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/core.test.js`
Expected: FAIL（`flattenToc is not a function`）

- [ ] **Step 3: 实现**

- `flattenToc` 递归，子项 `level+1`。
- `matchTocToSpine`：href 去 `#` 后先精确匹配 `spineHrefs`，失败再比较文件名（去路径、小写）；同一 spineIndex 只保留第一条。
- `flattenOutline` 与 `flattenToc` 同构，字段为 `title/dest`。
- `mapPdfOutline`：`dest` 为数组取 `dest[0].num`；为字符串时 `await pdfDoc.getDestination(dest)` 再取 `[0].num`，并用 `await pdfDoc.getPageIndex(ref)` 换算（假对象里 `getPageIndex` 直接返回 `ref.num`）；解析失败跳过该条。
- `buildEpubBook/buildPdfBook`：每块先切句，块有标题才在块首句处下锚；无标题块沿用 `chapters.length - 1`。
- `searchSentences`：`query.trim()` 为空返回 `[]`；用 `toLowerCase().indexOf()` 做字面匹配（不是正则）；片段取命中前后各 20 字，两端加 `…`；章节名取 `chapters[sentenceChapter[i]].title`，为 `-1` 时用 `bookName`；最多 `limit` 条。

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add js/reader-core.js tests/core.test.js
git commit -m "feat(core): EPUB/PDF 章节映射与全书搜索"
```

---

### Task 4: 接入 core（行为保持）

**Files:**
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `EB.core.splitSentences`、`EB.core.buildTxtBook`、`EB.core.flattenToc`、`EB.core.matchTocToSpine`、`EB.core.buildEpubBook`、`EB.core.flattenOutline`、`EB.core.mapPdfOutline`、`EB.core.buildPdfBook`
- Produces: 全局状态新增 `chapters`、`sentenceChapter`；`parseText(text)` 改为调用 `EB.core.splitSentences`。

- [ ] **Step 1: 替换 TXT 解析**

`handleFile` 的 TXT 分支拿到 `fullText` 后：

```js
const parts = EB.core.buildTxtBook(fullText);
applyBookParts(parts);
```

新增 `applyBookParts(parts)`：设置 `sentences = parts.sentences`、`sentenceChapter = parts.sentenceChapter`、`chapters = parts.chapters`，再走现有 `totalPages`/`renderPage(0,true)`/`updateProgress()` 逻辑。删除 `parseText` 里的切句循环，改为 `sentences = EB.core.splitSentences(text)`。

同时在 `touchBook` / `upsertBook` 里写入 `format`（`txt` / `epub` / `pdf`）；读旧记录时缺 `format` 就按 `enc` 推断（`enc` 为 `epub`/`pdf` 即格式，否则视为 `txt`）。

- [ ] **Step 2: 替换 EPUB 解析**

把 spine 循环改成先收集文本再交给 core：

```js
const nav = await book.loaded.navigation.catch(() => ({ toc: [] }));
const tocFlat = EB.core.flattenToc(nav.toc || []);
const spineTexts = [], spineHrefs = [];
for (const item of book.spine.items) {
  if (!item.href) continue;
  const doc = await book.load(item.href);
  spineTexts.push((doc.body || doc.documentElement)?.textContent || '');
  spineHrefs.push(item.href);
}
applyBookParts(EB.core.buildEpubBook(spineTexts, EB.core.matchTocToSpine(spineHrefs, tocFlat)));
```

- [ ] **Step 3: 替换 PDF 解析**

逐页收集文本后：

```js
const outline = await pdfDoc.getOutline().catch(() => null);
const flat = outline ? EB.core.flattenOutline(outline) : [];
applyBookParts(EB.core.buildPdfBook(pageTexts, await EB.core.mapPdfOutline(pdfDoc, flat)));
```

- [ ] **Step 4: 语法检查 + 手工回归**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 单测全绿；界面行为与 Task 1 后一致；三格式都能打开、朗读、恢复位置。

- [ ] **Step 5: 提交**

```bash
git add js/ui.js
git commit -m "refactor(ui): 解析接入 core 章节模型，行为保持不变"
```

---

### Task 5: 目录面板

**Files:**
- Modify: `speaker.html`
- Modify: `styles.css`
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `chapters`、`sentenceChapter`、`currentIdx`、`jumpTo(idx)`。
- Produces: `togglePanel(tab)`、`switchTab(tab)`、`renderToc()`、`markCurrentChapter()`、`closePanel()`、`escapeHtml(s: string): string`。

- [ ] **Step 1: 加结构**

`reader-header` 的 controls 里加：

```html
<button class="btn btn-stop" id="btnToc" onclick="togglePanel('toc')">☰ 目录</button>
```

`reader` 内、`content-wrap` 之前加浮层：

```html
<div class="side-panel" id="sidePanel">
  <div class="sp-tabs">
    <button class="sp-tab active" data-tab="toc" onclick="switchTab('toc')">目录</button>
    <button class="sp-tab" data-tab="search" onclick="switchTab('search')">搜索</button>
    <button class="sp-close" onclick="closePanel()">✕</button>
  </div>
  <div class="sp-body" id="tocList"></div>
  <div class="sp-body" id="searchPane" style="display:none">…</div>
</div>
```

- [ ] **Step 2: 加样式**

`.side-panel`：`position:absolute; top:0; right:0; width:280px; height:100%; background:var(--panel); border-left:1px solid var(--border); z-index:150; display:none; flex-direction:column;`，`.side-panel.show{display:flex}`；`@media (max-width:900px){.side-panel{width:85%}}`。目录项 `.toc-item` 按 `--indent` 缩进，`.toc-item.active` 用 `var(--accent)`。父容器 `.reader` 加 `position:relative`。

- [ ] **Step 3: 加逻辑**

```js
function renderToc() {
  const el = $('tocList');
  if (!chapters.length) { el.innerHTML = '<div class="sp-empty">未识别到章节</div>'; return; }
  el.innerHTML = chapters.map((c, i) =>
    `<div class="toc-item" style="padding-left:${12 + c.level * 14}px" data-idx="${c.startIdx}" data-ch="${i}">${escapeHtml(c.title)}</div>`
  ).join('');
  el.querySelectorAll('.toc-item').forEach(n => n.onclick = () => jumpTo(+n.dataset.idx));
  markCurrentChapter();
}
function markCurrentChapter() {
  const cur = sentenceChapter[currentIdx] ?? -1;
  document.querySelectorAll('.toc-item').forEach(n => n.classList.toggle('active', +n.dataset.ch === cur));
}
```

`highlight()` 末尾调用 `markCurrentChapter()`；`closePanel()` 移除 `.show`。`escapeHtml` 用 `textContent` 方式转义，避免书名带 HTML。

- [ ] **Step 4: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 有章节的书点目录跳转正确；无章节显示空状态；当前章节随朗读高亮。

- [ ] **Step 5: 提交**

```bash
git add speaker.html styles.css js/ui.js
git commit -m "feat(ui): 目录面板"
```

---

### Task 6: 主题与字号

**Files:**
- Modify: `styles.css`
- Modify: `speaker.html`
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `localStorage`。
- Produces: `applyTheme(name)`、`applyTypography(cfg)`、`openDisplayPanel()`；`<html data-theme>`。

- [ ] **Step 1: 变量化样式**

在 `styles.css` 顶部加 spec §7.3 的三组变量；把现有硬编码色值替换为 `var(--bg) / var(--panel) / var(--content) / var(--text) / var(--muted) / var(--accent) / var(--border) / var(--border-soft)`。正文加：

```css
.content { font-size: var(--reader-font-size, 17px); line-height: var(--reader-line-height, 1.9); max-width: var(--reader-width, 860px); }
```

- [ ] **Step 2: 防闪白内联脚本**

`<head>` 里、样式链接之前：

```html
<script>
  try { document.documentElement.dataset.theme = localStorage.getItem('eb_theme') || 'dark'; } catch (e) {}
</script>
```

- [ ] **Step 3: Aa 弹层**

`reader-header` 加 `Aa` 按钮与弹层，含三个主题色块、字号 `14–24`、行距 `1.5–2.2`、宽度三档（640/860/1100）。

- [ ] **Step 4: 逻辑**

```js
function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  localStorage.setItem('eb_theme', name);
}
function applyTypography(cfg) {
  const s = document.documentElement.style;
  s.setProperty('--reader-font-size', cfg.fontSize + 'px');
  s.setProperty('--reader-line-height', cfg.lineHeight);
  s.setProperty('--reader-width', cfg.width + 'px');
  localStorage.setItem('eb_typography', JSON.stringify(cfg));
}
```

启动时读 `eb_typography`，缺省 `{fontSize:17, lineHeight:1.9, width:860}`。`.content` 实际是居中列，宽度变量作用在 `.content` 的 `max-width` 上（`reader` 宽度不变）。

- [ ] **Step 5: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 三主题切换即时生效；字号/行距/宽度可调；刷新后保持。

- [ ] **Step 6: 提交**

```bash
git add speaker.html styles.css js/ui.js
git commit -m "feat(ui): 三套主题与字号行距宽度设置"
```

---

### Task 7: 全书搜索

**Files:**
- Modify: `speaker.html`
- Modify: `styles.css`
- Modify: `js/ui.js`

**Interfaces:**
- Consumes: `EB.core.searchSentences`、`chapters`、`sentenceChapter`、`jumpTo(idx)`。
- Produces: `runSearch()`、`renderSearchResults(results)`。

- [ ] **Step 1: 面板搜索页**

`searchPane` 内放输入框 `#searchInput`、结果容器 `#searchResults`；`reader-header` 加 `🔍` 按钮 `onclick="togglePanel('search')"`。

- [ ] **Step 2: 逻辑**

```js
function runSearch() {
  const q = $('searchInput').value;
  const results = EB.core.searchSentences(sentences, sentenceChapter, chapters, lastFileName || '本书', q, 200);
  renderSearchResults(results);
}
```

结果项显示 `chapterTitle` + `snippet`，点击 `jumpTo(result.idx)` 并给目标句加一次性 `flash` class（`setTimeout` 1.2s 移除）。输入框 `Enter` 触发，`input` 不做实时搜索。

- [ ] **Step 3: 验证**

Run: `npm test && node --check js/ui.js && npm start`
Expected: 中英文都能搜到；`.*` 按字面匹配；点击跳转正确并闪烁。

- [ ] **Step 4: 提交**

```bash
git add speaker.html styles.css js/ui.js
git commit -m "feat(ui): 全书搜索与跳转"
```

---

### Task 8: 朗读健壮性

**Files:**
- Modify: `js/speech.js`
- Modify: `js/ui.js`
- Create: `tests/speech.test.js`

**Interfaces:**
- Consumes: `speechSynthesis`、`SpeechSynthesisUtterance`、`sentences`、`currentIdx`。
- Produces:
  - `EB.speech.splitForSpeech(text: string, maxLen=180): string[]`
  - `EB.speech.classifyError(error: string): 'ignore' | 'retry' | 'advance'`
  - `EB.speech.speakSentence(index, callbacks)`；`window.toggleSpeak` 保留。

- [ ] **Step 1: 写失败测试**

`tests/speech.test.js`：

```js
const test = require('node:test');
const assert = require('node:assert');
const speech = require('../js/speech.js');

test('短句不切', () => {
  assert.deepStrictEqual(speech.splitForSpeech('短句。'), ['短句。']);
});

test('超长句按标点切分且拼回等于原文', () => {
  const text = '甲'.repeat(100) + '，' + '乙'.repeat(100) + '。';
  const parts = speech.splitForSpeech(text, 180);
  assert.ok(parts.length > 1);
  assert.ok(parts.every(p => p.length <= 180));
  assert.strictEqual(parts.join(''), text);
});

test('无标点时按上限硬切', () => {
  const text = '丙'.repeat(400);
  const parts = speech.splitForSpeech(text, 180);
  assert.deepStrictEqual(parts.map(p => p.length), [180, 180, 40]);
});

test('错误分类', () => {
  assert.strictEqual(speech.classifyError('interrupted'), 'ignore');
  assert.strictEqual(speech.classifyError('canceled'), 'ignore');
  assert.strictEqual(speech.classifyError('synthesis-failed'), 'retry');
  assert.strictEqual(speech.classifyError('not-allowed'), 'advance');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/speech.test.js`
Expected: FAIL（`splitForSpeech is not a function`）

- [ ] **Step 3: 实现切分与分类**

`splitForSpeech`：从 `maxLen` 往回在 `maxLen*0.5 ~ maxLen` 区间找最后一个 `，,、：:`，命中则在那里切；否则硬切 `maxLen`；循环到剩余 ≤ `maxLen`。`classifyError` 按上表映射。

- [ ] **Step 4: 语音列表重试与记忆**

`loadVoices()` 改为：首次为空时最多重试 5 次（每次 400ms），同时监听 `voiceschanged`；仍为空则在下拉框显示"系统语音未就绪，请稍后重试"。选中项写入 `localStorage.eb_voice`，启动时按 name 恢复，找不到就回退第一个中文语音。

- [ ] **Step 5: 接入朗读队列**

`speakCurrent()` 改为：取 `splitForSpeech(sentences[currentIdx])`，逐段 `speak`，段间 `onend` 推进；最后一段结束后 `currentIdx++`。`onerror` 先 `classifyError`：`ignore` 直接返回，`retry` 同段重试一次，`advance` 调到下一句。`stopSpeak`/`jumpTo` 时清空段进度。保留全局 `window.toggleSpeak = () => toggleSpeak()`。

- [ ] **Step 6: 跑测试与手工验证**

Run: `npm test && node --check js/speech.js && node --check js/ui.js && npm start`
Expected: 单测全绿；一段 5000 字无标点的文本能连续读完不中断；`Cmd+Shift+P` 仍能暂停/继续；重启后语音选择保持。

- [ ] **Step 7: 提交**

```bash
git add js/speech.js js/ui.js tests/speech.test.js
git commit -m "feat(speech): 长句切分、语音重试与错误分类"
```

---

### Task 9: 分发说明与打包验证

**Files:**
- Modify: `BUILD.md`

**Interfaces:**
- Consumes: 无。
- Produces: 分发包使用说明。

- [ ] **Step 1: 补文档**

`BUILD.md` 增加一节"发给别人"：

```markdown
## 发给别人（未签名）

未签名的 .app 通过微信/邮件/AirDrop/网盘传输会被 Gatekeeper 拦截，
表现为"无法打开"或"已损坏"。接收方执行：

    xattr -dr com.apple.quarantine "/Applications/电子书朗读.app"

或在「系统设置 → 隐私与安全性」点「仍要打开」（macOS 15 起只能走这里）。

Apple Silicon 上若提示无法打开，可在本机补 ad-hoc 签名：

    codesign --force --deep -s - "电子书朗读.app"
```

- [ ] **Step 2: 打包验证**

Run: `npm run dist`
Expected: `dist/` 产出 dmg；装到 `/Applications` 启动，界面有样式、目录/搜索/主题可用（确认 `build.files` 白名单已包含 `styles.css` 与 `js/**/*`）。

- [ ] **Step 3: 提交**

```bash
git add BUILD.md
git commit -m "docs: 补充未签名应用的分发说明"
```
