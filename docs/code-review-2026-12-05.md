# ebook-reader 代码审查报告

审查日期：2026-12-05
范围：`main.js` / `preload.js` / `library.js` / `js/reader-core.js` / `js/speech.js` / `js/ui.js` / `speaker.html` / `package.json` / `BUILD.md`
基线：`git@6ab086a`，32 个单测通过（须手动运行，见 P0-5）

---

## 一、总评

架构方向是对的：主进程只管文件与窗口、preload 只暴露最小 API、解析与朗读逻辑抽成可在 Node 测试的纯函数，托管书库用「SHA-1 命名 + 原子写索引 + 损坏自愈」也做得比较扎实。

主要风险集中在四处：

1. **依赖安全**：vendored 的 pdf.js 是 3.4.120，落在 CVE-2024-4367 影响区间。
2. **状态一致性**：`currentBookId` 生命周期没有收口，会把阅读进度写到错误的书。
3. **朗读链的竞态**：没有"代次令牌"，cancel/speak 交错时可能重复入队。
4. **性能上限**：200MB 文件全文解码 + 整份 Buffer 走 IPC + 每本书写一遍索引，在书多/文件大时明显卡。

以下按优先级排列，P0 建议本轮修，P1 下一轮，P2/P3 排期处理。

---

## 二、P0 高危（建议立刻修）

### P0-1 pdf.js 3.4.120 存在 CVE-2024-4367

`lib/pdf.min.js` 内版本字符串为 `3.4.120`。该 CVE 覆盖 pdf.js ≤ 4.1.392：恶意 PDF 可在渲染进程执行任意 JS（通过 `fontMatrix` 注入）。

当前应用缺三层防护，叠加后风险被放大：

- 没有 CSP（`speaker.html` 无 `Content-Security-Policy` meta）
- `nodeIntegration: false` 挡不住 XSS 通过 `electronAPI.library.*` 做任意路径导入（见 P0-4）
- 渲染进程可调用 `library:import-file` 把任意文件读进书库

**修复**：

1. 升级 pdf.js 到 4.2.67+（或 5.x），同步更新 `pdf.worker.min.js`，注意 4.x 的 ESM 构建与 `pdfjsLib` 全局名变化。
2. `speaker.html` 的 `<head>` 加 CSP：

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'">
```

注意现有页面大量使用内联 `onclick=` 与内联 `<script>`，加 CSP 前需要改成 `addEventListener`（`speaker.html` 第 27/39-47/86-88/99-107/116-137 行附近），否则会被 `script-src` 拦掉。建议先做这一步改造，再加 CSP。

### P0-2 单实例锁不完整，二次启动无反应

`main.js:8-10`：

```js
if (!app.requestSingleInstanceLock()) {
    app.quit();
}
```

问题：`app.quit()` 是异步启动退出流程，本进程随后仍继续执行到注册 IPC、`whenReady`；而真正需要的是把已存在的窗口顶到前台。当前行为是——窗口还"活着但已退出流程中"，再点一次图标没有任何可见反应。

**修复**：

```js
if (!app.requestSingleInstanceLock()) {
    app.exit(0);           // 或 app.quit(); return;（CommonJS 允许顶层 return）
} else {
    app.on('second-instance', () => {
        if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
        else createWindow();
    });
}
```

### P0-3 阅读进度会写到"上一本书"

`js/ui.js:87-96` 与 `534-548` 的组合：

- `openLibraryBook(id)` 先 `currentBookId=id`，再走 `handleFile`
- `handleFile` 只在 `r.ok` 时才更新 `currentBookId`；拖入新文件时若导入失败（超限、格式不支持、磁盘满），`currentBookId` **仍是上一本书的 id**
- 之后 `saveProgress()`（第 476 行）不带任何书名/句子校验，直接 `updateProgress(currentBookId, currentIdx, sentences.length)`

结果：A 书的阅读位置被 B 书的句数覆盖，`total` 也变成 B 的长度，书架上 A 的进度条错乱。

另外 `showHome()`（501 行）也没有清空 `currentBookId`，回到首页后 5 秒定时器仍在写。

**修复**：

```js
async function handleFile(file){
    if(!file)return;
    const myLoad=++loadToken;
    stopSpeak();
    currentBookId='';            // 先断开旧书，避免失败时串写
    pendingRestore=false;
    ...
}
function showHome(){
    currentBookId=''; pendingRestore=false;
    ...
}
// saveProgress 再加一道兜底：句子数与书库记录严重不符时不写
function saveProgress(){
    if(!currentBookId||!window.electronAPI?.library)return;
    const b=libraryBooks.find(x=>x.id===currentBookId);
    if(!b)return;
    electronAPI.library.updateProgress(currentBookId,currentIdx,sentences.length);
}
```

### P0-4 `library:import-file` 接受任意绝对路径

`main.js:36` 直接把渲染进程传来的 `p` 透传给 `getLibrary().importFile(p)`，`library.js` 只校验扩展名与大小。这意味着渲染进程可以把 `~/.ssh/id_rsa` 改个名（或直接以任意文件路径）复制进书库，再通过 `library:open` 读回内容 —— 与上一次提交「移除按绝对路径读取的 IPC」的安全意图正好相反。

在 P0-1 的 pdf.js 漏洞场景下，这是一条完整的「恶意 PDF → XSS → 读任意本地文件」链路。

**修复**（最小改动）：

```js
ipcMain.handle('library:import-file', (event, p) => {
    if (typeof p !== 'string' || p.length > 4096) return { ok: false, error: 'bad path' };
    const abs = path.resolve(p);
    const ext = path.extname(abs).toLowerCase();
    if (!['.txt', '.epub', '.pdf'].includes(ext)) return { ok: false, error: 'unsupported format' };
    // 可选：限制在常用目录（home / Desktop / Downloads / Documents）
    return getLibrary().importFile(abs);
});
```

更彻底的做法是把"拖拽导入"改成 preload 里用 `webUtils.getPathForFile` 得到的路径 + 主进程侧校验后的 token，渲染层不再直接拼路径。

### P0-5 `npm test` 脚本已失效

`package.json:9` 是 `node --test tests/`，在当前 Node 22 下直接报：

```
Error: Cannot find module '.../ebook-reader/tests'
```

实测 `node --test tests/*.test.js` 可以跑通 32 个用例。也就是说现在 `npm test` 永远是红的，回归测试形同虚设。

**修复**：

```json
"test": "node --test tests/*.test.js"
```

或 `"test": "node --test"`（Node 22 会自动发现 `*.test.js`）。

---

## 三、P1 逻辑与体验问题

### P1-1 切换 TXT 编码会丢阅读位置

`reloadWithEncoding()`（`ui.js:31-40`）→ `parseText()` → `applyBookParts()`，而 `applyBookParts` 里 `if(!isPlaying) currentIdx=0;`、`currentPage=0`、`renderPage(0,true)`。用户读到第 3000 句改一下编码，直接回到第一页。

修复：`applyBookParts` 增加 `preservePos` 参数，重建后用 `clampIndex(oldIdx, sentences.length)` 重新定位并 `renderPage`。

### P1-2 新书也提示"已恢复到第 0 句"

`openLibraryBook` 无条件 `pendingRestore=true`，`restoreReadingPosition` 命中后固定 `showStatus('↩️ 已恢复到第 '+currentIdx+' 句')`。首次打开的书（`idx=0`）也会弹这句。

修复：`pendingRestore = !!(b && b.idx > 0)`，或 status 里 `currentIdx>0 ? '已恢复…' : '开始阅读'`。

### P1-3 朗读链缺少"代次令牌"，存在重复入队/跳句

`speakChunk`（`ui.js:268-305`）的 `onend` / `onerror` 闭包只看 `isPlaying` 这个布尔量。竞态路径：

1. 播放中 → `jumpTo` 调 `speechSynthesis.cancel()`，旧 utter 的 `end`/`error` 事件是**异步**派发的；
2. 紧接着 `speakCurrent()` 把 `isPlaying` 置回 true 并入队新 utter；
3. 旧 utter 的 `onend` 此时才到 → `speechChunkIdx++` 并再 `speakChunk()` → 新 utter 被叠加/跳过一段。

Chrome 下 `cancel()` 通常派发 `error: canceled|interrupted`（`classifyError` 会归为 ignore，所以大部分情况下侥幸没炸），但 `stop` → 立刻 `play`、`jumpTo` 连点、系统 TTS 卡顿时都能触发。

修复：给每次朗读会话加令牌，所有回调校验令牌一致：

```js
let speechToken=0;
function speakCurrent(){
    const token=++speechToken;
    ...
    function speakChunk(){
        if(!isPlaying||token!==speechToken)return;
        ...
        utter.onend=()=>{ if(token!==speechToken)return; ... };
        utter.onerror=()=>{ if(token!==speechToken)return; ... };
    }
    speakChunk();
}
```
`stopSpeak()` / `jumpTo()` 里 `speechToken++` 即可让全部旧回调失效。

### P1-4 PDF / EPUB 文档从不释放

`handleFile` 每解析一本书都新建 `pdfjsLib.getDocument(...)` / `ePub(...)`，全项目没有一处 `pdfDoc.destroy()` / `book.destroy()`。反复"换一本"会持续累积 worker 与文档缓存（pdf.js 还会缓存已 `getPage` 的页对象）。

修复：

```js
let currentPdfDoc=null, currentEpubBook=null;
// 加载新书前
if(currentPdfDoc){ currentPdfDoc.destroy().catch(()=>{}); currentPdfDoc=null; }
if(currentEpubBook){ currentEpubBook.destroy(); currentEpubBook=null; }
// 解析成功后赋值
```

### P1-5 PDF 文本用 `join(" ")` 拼接，中文断字

`ui.js:112`：

```js
const textContent = await page.getTextContent();
pageTexts.push(textContent.items.map(item => item.str).join(" "));
```

很多中文 PDF 的 `items` 是逐字（甚至逐偏旁）粒度的，直接 `join(" ")` 得到 `"中 文 字 内 容"`：

- 朗读时每个字之间停顿，极不自然
- `splitSentences` 按标点分句依然能分，但 `searchSentences` 搜"中文"直接搜不到（中间有空格）

修复：按 `item.transform[4]`（x 坐标）与上一 item 的结束位置判断是否需要空格，且相邻汉字之间不加空格：

```js
function joinItems(items){
    let out='', prevEndX=null, prevY=null;
    for(const it of items){
        if(!it.str)continue;
        const x=it.transform[4], y=it.transform[5];
        if(out && prevEndX!=null){
            const gap=x-prevEndX;
            const cjk=/[\u4e00-\u9fff]/.test(it.str[0]) || /[\u4e00-\u9fff]/.test(out.slice(-1));
            const lineBreak=Math.abs(y-(prevY||y))>1;
            if(lineBreak) out+='\n';
            else if(!cjk && gap>1) out+=' ';
        }
        out+=it.str;
        prevEndX=x+(it.width||0); prevY=y;
    }
    return out;
}
```

### P1-6 EPUB 章节加载方式不稳

`ui.js:147-154` 直接 `for(let item of book.spine.items)` 拿 `item.href` 再 `book.load(item.href)`：

- spine item 的 `href` 可能是相对 manifest 的路径，直接当 URL 传给 `load` 在多层目录 / 带 `../` 的 epub 上会 404
- 未处理 `book.spine.items` 为空（部分 epub 的 spine 在解析完成前是空）

修复：用官方推荐路径 `book.spine.each(item => item.load(...))`，或 `await book.load(item.url || item.href)`，并对空 spine 给出"该 EPUB 无可读页面"提示。

### P1-7 设置持久化不一致

已持久化：`eb_voice`、`eb_theme`、`eb_typography`。
未持久化：`rateSlider` / `pitchSlider` / `volumeSlider`（`speaker.html:57-69` 硬编码 value，`ui.js` 只更新显示值）。每次启动语速都回到 1.0。

修复：仿 `TYPO_KEY` 加 `eb_speech`，启动时回填三个滑块与 `rateValue/pitchValue/volumeValue`。

### P1-8 `handleFile` 三分支重复的"进入阅读器"代码

`ui.js:115-120 / 156-161 / 192-197` 三处几乎逐行相同（设置 title、隐藏 dropZone/bookshelf、显示 reader、设置 sizeText）。抽一个 `enterReader(file, metaText)`，减少后续改动漏改某一分支的概率（这类重复已经导致 EPUB/PDF 分支忘了设 `lastFileBuf`，`encSelect` 对它们无效但依然显示）。

### P1-9 编码下拉框对 PDF/EPUB 无效但依然展示

`encSelect` 是全局设置，切到 PDF/EPUB 后仍在标题栏显示，改了没反应（`reloadWithEncoding` 里 `if(!lastFileBuf)return;` 静默返回）。建议在非 TXT 时隐藏或禁用该项。

---

## 四、P2 性能问题

### P2-1 `importFolder` 每个文件都读写一遍整份索引（O(n²) IO）

`library.js:112-174`：`walkFiles` 里对每个文件调 `importFileUnlocked`，而它内部 `readIndex()` + `writeIndex()`。导入 200 本书 = 200 次 JSON 读写 + 200 次 rename。

修复：把 `importFolder` 改成"读一次索引 → 循环只做复制和内存 add → 结尾写一次"，失败回滚时用临时索引副本。

### P2-2 整份书走 IPC，200MB 文件峰值内存翻倍

`readBook` 返回 `Buffer`（`library.js:184-194`），`ipcRenderer.invoke` 的结构化克隆会把 Buffer 序列化成 `Uint8Array` 深拷贝过一次。200MB 上限下：主进程 200MB + 传输 200MB + 渲染进程 200MB + 解码成字符串再 200~400MB。

修复方向（按性价比排序）：

1. 自定义协议：`protocol.registerFileProtocol('book', ...)` 只允许 `book://<id>`，渲染进程 `fetch('book://'+id)` 拿 `ArrayBuffer`，可流式、不占主进程堆。
2. 或压缩上限：TXT 单独限 20MB（见 P2-3）。

### P2-3 大文件编码检测串行全量解码

`ui.js:10-27` 的 `detectEncoding` 对整份 Buffer 依次试 `utf-8(fatal)` → `gb18030(fatal)` → `big5(fatal)` → `gbk(fatal)`，最后还有一轮 4 种非 fatal 解码统计替换字符率。200MB TXT 最坏要解码 8 次、每次几百 MB 的临时字符串，主线程直接卡死数秒到数十秒。

修复：

```js
function detectEncoding(buf){
    const head = buf.length>65536 ? buf.subarray(0,65536) : buf;   // 采样检测
    ... // 后续全部用 head
}
```

并对 TXT 设更小上限（如 20MB），PDF/EPUB 保留 200MB。

### P2-4 `splitSentences` 逐字符字符串拼接

`js/reader-core.js:20-35` 用 `buf += ch` 累加。正常文本（几百字一句）没问题，但遇到"整页无标点的长段落"或"一句话 10 万字的网络小说"时，单个 buf 反复扩容，GC 压力明显；`buildTxtBook` 还会把它跑一遍全文。

修复：改成索引扫描 + `slice`：

```js
function splitSentences(text){
  const raw=String(text==null?'':text).replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  const out=[]; let start=0;
  for(let i=0;i<raw.length;i++){
    if(SPLIT_CHARS.includes(raw[i])){
      const t=raw.slice(start,i+1).trim();
      if(t)out.push(t);
      start=i+1;
    }
  }
  const tail=raw.slice(start).trim();
  if(tail)out.push(tail);
  return out;
}
```

注意 `SPLIT_CHARS.includes` 是字符串包含，每字符一次调用；可换成 `Set`（`SPLIT_SET.has(ch)`）省掉线性查找。

### P2-5 搜索每句 `toLowerCase()`

`searchSentences`（第 192-209 行）在循环内对每句都调用 `toLowerCase()`。书有 50 万句时，一次搜索 = 50 万次字符串分配。

修复：首次搜索时惰性构建（或解析时构建）一份小写数组并缓存，后续搜索复用；`q` 的 needle 也只在外部算一次（现已如此）。

### P2-6 `mapPdfOutline` 逐条 await 串行

`reader-core.js:142-166`：每个 outline 条目都要 `await pdfDoc.getPageIndex(ref)`，串行 N 次跨 worker 往返。大纲 300 条时明显拖慢打开速度。

修复：先收集需要解析的条目，`Promise.all` 并发（内部有 catch，安全）。

### P2-7 PDF 逐页串行 + 不 `cleanup`

`ui.js:109-113`：

```js
for(let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++){
    const page = await pdfDoc.getPage(pageNum);
    ...
}
```

- 串行：500 页要 500 次串行往返
- pdf.js 会缓存 `getPage` 的页对象，整本解析完内存里挂着全部页

修复：分批并发（每批 8~16 页），每页取完 `page.cleanup()`；进度上给一个"正在解析 x/N 页"的提示，避免用户以为卡死。

### P2-8 进度写入频率过高

`ui.js:565` 每 5 秒 `saveProgress()`，而 `updateProgress` 会整份 `library.json` 落盘（经 serialize 串行队列）。朗读一小时 = 720 次写盘。

修复：加脏标记 + 延迟合并：

```js
let progressDirty=false, flushTimer=null;
function saveProgress(){ progressDirty=true; scheduleFlush(); }
function scheduleFlush(){ if(flushTimer)return; flushTimer=setTimeout(flushProgress,8000); }
```

并在 `beforeunload`、`win.on('hide')`、`app.on('before-quit')` 各补一次强制 flush。

### P2-9 高亮刷新全量遍历

`highlight()`（312 行）与 `renderCurrentHighlight()`（445 行）逻辑重复，都是 `document.querySelectorAll('.sentence')` 全量遍历 + `scrollIntoView`。每句开始触发一次，500 个节点 × 每句一次 = 可观的 GC 与布局开销。

修复：合并为一个函数；只对"离开的上一句"和"进入的当前句"做 class 切换，滚动只做一次（且只在当前句不在视口内时滚动）。

---

## 五、P3 一致性与清理

1. **`netDir` 是死参数**：`main.js:15-18` 仍传 `netDir: path.join(app.getPath('home'), 'data', 'ebook-net')`，而 `createLibrary` 只解构 `{ baseDir }`，该路径从未被使用；`library.js:1` 的注释还写着"网络书区"。删掉。
2. **残留过期 UI 文案**：`ui.js:509` 空书库提示里的"导入文件夹 / 网络书区"——功能已移除，用户会找不着入口。
3. **`BUILD.md` 大面积过期**，与实际实现对不上，容易误导后续维护：
   - 仍写"主进程 IPC 文件读取"、"`electronAPI.readFileByPath`"（已删除，`tests/structure.test.js` 专门断言它不存在）
   - 仍写"书架存储：localStorage（`txt_reader_books_v1`），字段含 `path` 绝对路径"（已迁移为 `library.json` 托管书库）
   - 仍写"`cd tools/ebook-reader`"，实际路径是 `IdeaProjects/vfund/ebook-reader`
   - "智能书架：记录文件绝对路径、文件移动后自动回退重选"——这套逻辑已随提交 6ab086a 一起移除
4. **`app.whenReady` 的 async 无 catch**（`main.js:111-122`）：若 `getLibrary().ensure()` 因权限/磁盘失败 reject，窗口和托盘都不会创建，用户在 Dock 上点一下毫无反应。加 `.catch(e => { dialog.showErrorBox('启动失败', e.message); app.exit(1); })`。
5. **`showOpenDialog` 没传父窗口**：`main.js:38` 未传 `win`，macOS 下不会以 sheet 形式挂在窗口上，可能出现在别的屏幕/窗口后面。加第二参数 `[win]`。
6. **托盘图标未声明模板图**：`main.js:91` 生成的是彩色位图，深色菜单栏下观感一般；若仅黑白轮廓可用 `icon.setTemplateImage(true)`。
7. **`toggleSpeak` 依赖 `executeJavaScript` 字符串**（`main.js:76-78`）：靠渲染层全局函数名，属脆弱契约；渲染进程崩溃/尚未加载时静默失败。建议改成 `win.webContents.send('speak:toggle')` + preload 暴露 `onToggleSpeak`。
8. **`library.json` 无 schema 校验**：JSON 合法但字段畸形（如 `books` 里某条缺 `file`）会一路带到 `readBook` 拼出 `undefined` 路径。`readIndex` 里补一条规范化/过滤即可。
9. **索引重建丢原名与进度**：`rebuildFromBooks` 后 `name` 变成 `id.ext`，`idx/total` 归零。可接受，但应在 UI 上标注 `source: recovered`（现状 `source` 字段有，书架也显示，OK，仅提示一句）。
10. **无 lint / 无 CI**：`.gitignore` 干净，仓库 24 个文件无垃圾文件。建议加 `eslint`（或至少 `--check` 语法校验）与 GitHub Actions 跑 `npm test`，防止再出现 P0-5 这种脚本静默失效。

---

## 六、建议的修复顺序

| 顺序 | 事项 | 影响 | 工作量 |
|---|---|---|---|
| 1 | P0-5 修 `npm test` | 恢复回归能力 | 1 行 |
| 2 | P0-2 单实例锁 + second-instance | 启动体验 | 10 行 |
| 3 | P0-3 `currentBookId` 生命周期收口 | 数据正确性 | 10 行 |
| 4 | P0-4 import-file 路径校验 | 安全 | 15 行 |
| 5 | P0-1 pdf.js 升级 + CSP（需先改内联事件） | 安全 | 半天 |
| 6 | P1-3 朗读代次令牌 | 播放稳定性 | 30 行 |
| 7 | P1-4 文档 destroy + P1-1 保位 + P1-2 提示 | 内存/体验 | 40 行 |
| 8 | P1-5 PDF 拼接 + P1-6 EPUB 加载 | 解析质量 | 60 行 |
| 9 | P2-1 批量索引、P2-3 采样检测、P2-7 页并发 | 性能 | 半天 |
| 10 | P3 清理死代码与过期文档 | 可维护性 | 1 小时 |

---

## 七、可以保持不动的部分

避免过度重构，以下几点现状是合理的：

- `library.js` 的 SHA-1 命名 + `writeIndex` 临时文件 + rename 原子替换 + `readIndex` 损坏时备份重建，考虑得比较完整；
- `serialize()` 串行化写操作，避免并发覆盖索引；
- `preload.js` 只暴露 `getPathForFile` 与 `library.*`，没有把 `ipcRenderer` 直接丢给渲染层；
- `backgroundThrottling: false` 解决隐藏窗口朗读中断，是正确的取舍；
- `speaker.html` 用 `textContent` + `escapeHtml` 渲染书名/目录/搜索结果，没有把解析内容当 HTML 插入；
- `js/reader-core.js` / `js/speech.js` 的 UMD 包装让同一套逻辑既能跑浏览器又能跑 `node --test`，测试 32 个用例覆盖了分句、章节、TOC 匹配、搜索、去重、索引自愈等关键路径。
