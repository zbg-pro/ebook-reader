# 电子书朗读器：章节导航、搜索、主题与字号

- 日期：2026-12-05
- 状态：待评审（builder check 已完成，问题已并入本文）
- 目标仓库：`zbg-pro/ebook-reader`
- 基线：`master`（`5a18548`，单文件 `speaker.html`）

## 1. 为什么做

当前版本已经能读 TXT / EPUB / PDF，但三个格式都被"拉平成一维句子数组"：

- EPUB 循环 `book.spine.items` 只取 `textContent` 拼接，章节标题和边界丢掉了；
- PDF 逐页取文本后用 `\n` 拼接，页码边界只体现在换行；
- TXT 从未做过标题识别。

结果是：长书只能靠"下一页 / 拖进度条"定位，500 句一页，找第 12 章要翻很久；也没有全书搜索。另外配色是硬编码的一套深色，字号固定 16px/1.9，久读不舒适；长段落没有标点时会被当成一个超长句，macOS 上 `SpeechSynthesisUtterance` 会截断或直接中止。

用户目标是自用，可能发给一两位同事（不签名，附 `xattr` 说明即可）。

## 2. 目标

1. **目录**：EPUB 用原生 `book.navigation.toc`，PDF 用 `pdfDoc.getOutline()`，TXT 用标题正则识别；点章节跳到该章第一句。
2. **全书搜索**：关键词扫全部句子，结果列表带章节名和片段，点击跳转。
3. **主题**：深色 / 浅色 / 护眼三套，可切换并记忆。
4. **排版**：字号、行距、正文宽度可调并记忆。
5. **朗读健壮性**：超长句在**朗读阶段**二次切分（句子模型不变）；`getVoices()` 为空时重试并给出明确提示；区分"我们自己 cancel 造成的 error"和真实失败。
6. **可维护性**：把内联 CSS/JS 拆开，建立"章节 → 句子"两级模型，为后续书签/笔记留位置。

## 3. 非目标

- 不做书签、笔记、划线、云同步、多窗口、移动端。
- 不做"单章循环 / 读到章末自动停"（下一轮再说）。
- 不引入构建工具、框架、打包器；保持 `file://` 直接可跑。
- 不改签名/公证流程；只在 `BUILD.md` 补一段分发说明。
- 不做 PDF 版面还原（多栏、页眉页脚），沿用现有纯文本抽取。
- **不改句子切分规则**（见 §6.2）。

## 4. 约束

- Electron 41，`webPreferences.contextIsolation: true`，渲染进程无 Node。
- 页面以 `file://` 加载：**不能用 ES module**（origin 为 null 会被拦），只能用普通 `<script>` 顺序加载。
- 无网络请求；持久化只能用 `localStorage`。
- `main.js` 本轮不改，但它依赖的全局函数必须保留（见 §7.4）。
- 兼容已有书架数据（key `txt_reader_books_v1`），阅读位置语义不变。

## 5. 方案

### 5.1 已排除的方案

**A. 原地增量**：继续在 `speaker.html` 里堆代码。零回归风险，但文件会到 1100+ 行；而且目录跳转绕不开改 `parseText` 的数据结构，等于把重构埋进更大的文件。

**C. Vite + 框架**：个人工具，构建链和依赖的收益抵不过复杂度，且会破坏 `file://` 直接可跑的现状。

### 5.2 选定方案：轻拆分 + 章节模型

```
speaker.html        仅保留结构与脚本/样式引用
styles.css          CSS 变量、三套主题、全部组件样式
js/reader-core.js   EB.core：解析、章节、分句、分页、位置恢复
js/speech.js        EB.speech：语音列表、朗读队列、长句切分、错误处理
js/ui.js            EB.ui：拖放、书架、目录/搜索面板、设置、进度条
```

加载顺序：`reader-core.js` → `speech.js` → `ui.js`，各自挂到 `window.EB`。HTML 里现有的 `onclick="togglePlay()"` 等内联事件全部移除，改由 `ui.js` 统一 `addEventListener`。**唯一例外**：必须额外保留 `window.toggleSpeak`，因为 `main.js` 通过 `executeJavaScript` 调用它（§7.4）。

## 6. 数据模型

```js
Book = {
  name, format: 'txt'|'epub'|'pdf', encoding, sizeBytes,
  sentences: string[],        // 显示 + 朗读的统一单位，切分规则与现版本完全一致
  sentenceChapter: Int32Array,// 每句所属章节下标，-1 = 首个章节之前的内容
  chapters: [{ title, level, startIdx }],
  totalSentences
}
```

`chapters[i].startIdx` 指向该章第一句；章的结束位置 = 下一章 `startIdx`。跳转章节 = `jumpTo(startIdx)`，高亮和进度条沿用现有逻辑。

**`sentenceChapter` 的归属规则**：某句属于"它之前最近的一个章节锚点"，锚点之前的内容为 `-1`。`-1` 在目录里不高亮任何项，搜索结果显示书名。

### 6.1 解析流程

1. **抽取**：按格式得到带边界的块。
   - **EPUB**：`await book.loaded.navigation` 拿 `nav.toc`（嵌套 `{label, href, subitems}`，按深度展开成 `level`）；`book.spine.items` 逐项 `book.load(href)` 取 `body.textContent`。toc 条目的 `href` 去掉 `#anchor` 后与 spine 的 href 匹配（先精确、再按文件名），命中则在该 spine 项第一句处下锚。**未命中的 spine 项不生成"第 N 节"条目**，其内容归入前一个锚点（或 `-1`）。toc 为空 → `chapters = []`，不显示目录内容。
   - **PDF**：`pdfDoc.getOutline()` 递归展开，`dest` 为数组时取 `dest[0].num` 作为页下标，为字符串时走 `pdfDoc.getDestination()` + `getPageIndex()`；记录"标题 → 页"。逐页 `getTextContent()`，保留页码边界，记录每页第一句的下标。**outline 为 null → `chapters = []`**，不造"第 X 页"伪章节，面板提示"该 PDF 无内置书签"，搜索结果显示书名。
   - **TXT**：按行扫描识别标题。若命中 ≥3 条标题且第一个标题之前有非空文本，则生成一条 `{title:'前言', level:0, startIdx:0}`；之后每个标题一个锚点。命中 <3 条 → `chapters = []`，全部 `sentenceChapter = -1`。
2. **分句**：每章内部切句后追加到全局 `sentences`，同时写 `sentenceChapter`。
3. **分页**：每 500 句一页（`PAGESIZE` 保持不变）。

### 6.2 分句规则（保持现状，不新增边界）

沿用现有实现，逐字不变：

- 硬边界：`。！？!?；;\n`
- 不新增 `…`，不做解析期长句切分。

这样同一本书的 `sentences` 下标与现版本**完全一致**，书架里已有的 30 本书恢复位置不会漂移。长句问题在朗读阶段解决（§9），不进入模型。

### 6.3 TXT 标题正则

依次尝试，行长度超过 40 字不算标题：

```
^\s*第[0-9零一二三四五六七八九十百千万两]+[章卷回篇部节]\s*.{0,30}$
^\s*(Chapter|CHAPTER)\s+\d+\b.{0,40}$
^\s*(序章|楔子|前言|序言|后记|尾声|终章|番外)\s*.{0,20}$
^\s*\d{1,4}[、.．]\s*.{1,40}$
```

整本命中少于 3 条视为"无章节"，不显示目录入口。章节数上限 500。

## 7. 界面

### 7.1 侧边面板（目录 + 搜索）——浮层，不挤压正文

- `reader-header` 增加两个按钮：`☰ 目录`、`🔍 搜索`，打开同一个右侧**绝对定位浮层**（宽 280px，右侧贴齐阅读区，高度撑满内容区），正文不重排。
- 窗口宽度 < 900px 时，面板改为覆盖 85% 宽。桌面默认 1100px，浮层盖住正文右侧一部分，关闭即恢复。
- 面板顶部两个标签页：**目录** / **搜索**。
- 目录：按 `level` 缩进，当前章节根据 `currentIdx` 高亮；点击 `jumpTo(startIdx)`，面板保持打开。`chapters` 为空时显示空状态文案，入口按钮仍可点。
- 搜索：输入框 + 结果列表（章节名或书名 + 命中片段），最多 200 条；点击跳转并把目标句闪一下（临时 class）。**不做正文内 `<mark>` 常驻高亮**。
- 正文宽度档位 `640 / 860 / 1100` 作用在 `.content` 的 `max-width` 上，与面板浮层互不影响。

### 7.2 显示设置（Aa 弹层）

- `reader-header` 增加 `Aa` 按钮，点击弹出小面板：
  - 主题：深色 / 浅色 / 护眼（三个色块按钮）
  - 字号：14–24，默认 17
  - 行距：1.5–2.2，默认 1.9
  - 宽度：窄 640 / 中 860 / 宽 1100，默认 860
- 原有 `settings` 行（语音、语速、音调、音量、编码）保持不变。

### 7.3 主题变量

```css
:root[data-theme="dark"]  { --bg:#1a1a2e; --panel:#16213e; --content:#0d1117; --text:#e0e0e0; --muted:#888; --accent:#e94560; --border:#0f3460; --border-soft:#1a2332; }
:root[data-theme="light"] { --bg:#f5f5f0; --panel:#ffffff; --content:#ffffff; --text:#24292f; --muted:#6a737d; --accent:#c0392b; --border:#d8dee4; --border-soft:#e6eaef; }
:root[data-theme="sepia"] { --bg:#f4ecd8; --panel:#fbf5e6; --content:#f8f1e3; --text:#4b3a2a; --muted:#8a7a66; --accent:#a0522d; --border:#dccfb8; --border-soft:#e6dcc8; }
```

默认 `dark`。`<head>` 里放一段最小内联脚本，先读 `localStorage` 写 `data-theme`，避免首屏闪白。PDF/EPUB 都是纯文本渲染，主题只作用于外壳和正文样式，不影响书籍自身排版。

### 7.4 全局快捷键兼容（必须保留）

`main.js` 的 `toggleSpeak()` 通过 `executeJavaScript('typeof toggleSpeak === "function" && toggleSpeak()')` 调全局函数。重构后 `ui.js` 必须：

```js
window.toggleSpeak = () => EB.speech.toggle();
```

否则 `Cmd+Shift+P` 静默失效。"不污染全局"只约束新增模块，不适用于这个兼容别名。

## 8. 持久化

| key | 内容 |
|---|---|
| `eb_theme` | `dark` / `light` / `sepia` |
| `eb_typography` | `{fontSize, lineHeight, width}` |
| `eb_voice` | 选中的语音 name |
| `txt_reader_books_v1` | 书架，沿用；新增 `format` 字段，旧记录缺字段时按 `enc` 推断 |

句子下标语义不变（§6.2），恢复位置仍用 `idx`，只需 `idx = Math.min(idx, totalSentences - 1)` 防越界。

## 9. 朗读健壮性

- `loadVoices()`：监听 `voiceschanged`；首次为空时最多重试 5 次（每次 400ms），仍为空则显示"系统语音未就绪，请稍后重试"。
- 选中语音按 `eb_voice` 恢复，找不到就回退第一个中文语音。
- **长句切分（仅朗读阶段）**：单句 > 180 字时按标点切成多段 utterance，逐段朗读；切点优先 `，,、：:`（在 180 字的 50%–100% 区间内找最靠后的一个），找不到就按 180 字硬切。句子下标、高亮、进度都不变，只是同一句会连续读几段。
- `utter.onerror`：`interrupted` / `canceled` 直接忽略（是我们自己 cancel 造成的）；其余错误同段重试一次，再失败则跳到下一句并在状态条提示。

## 10. 打包

`package.json` 的 `build.files` 当前是：

```json
["main.js", "preload.js", "speaker.html", "lib/**/*"]
```

必须补上 `"styles.css"` 和 `"js/**/*"`，否则 `npm run dist` 出来的 dmg 缺样式和脚本，`npm start` 正常但安装包是坏的。回归清单里加一条"用打出来的 dmg 安装启动一次"。

## 11. 风险与回归

主要风险是重构引入回归。每步完成后跑手工清单：

1. TXT：UTF-8 / GB18030 / Big5 各一本，编码切换后重新解码，书架恢复位置。
2. EPUB：打开、目录层级、跳章、恢复位置。
3. PDF：打开、文本顺序、恢复位置；有书签和没书签各一本。
4. 书架：按路径直接打开、文件被移动时的回退、删除。
5. 朗读：播放/暂停/继续/停止、点句跳转、全局快捷键、托盘。
6. 主题/字号：切换后刷新仍生效；三种主题下正文可读。
7. 搜索：中文、英文、无结果、跳转。
8. 打包：`npm run dist` 后装 dmg，确认样式与脚本都在。

## 12. 交付顺序

1. 拆分文件 + 章节模型 + 回归基线（**行为不变**：分句规则、句子下标、书架恢复全部保持不变；只新增章节元数据）。
2. 目录。
3. 主题 + 字号。
4. 搜索。
5. 朗读健壮性（长句切分、voice 重试、error 分类）。
6. `package.json` 白名单 + `BUILD.md` 补分发说明（`xattr -dr com.apple.quarantine`、隐私与安全性放行、Apple Silicon 的 ad-hoc 签名提醒）。

## 13. 留给实现者的决定

- 三套主题的具体色值和对比度微调。
- 面板/弹层的动画与具体间距。
- 搜索结果的片段长度与排序。
- 各文件内部的函数拆分粒度。
- 用哪几本书做回归样本。
