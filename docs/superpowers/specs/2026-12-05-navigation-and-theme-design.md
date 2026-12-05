# 电子书朗读器：章节导航、搜索、主题与字号

- 日期：2026-12-05
- 状态：待评审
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
5. **朗读健壮性**：超长句二次切分；`getVoices()` 为空时重试并给出明确提示；区分"我们自己 cancel 造成的 error"和真实失败。
6. **可维护性**：把内联 CSS/JS 拆开，建立"章节 → 句子"两级模型，为后续书签/笔记留位置。

## 3. 非目标

- 不做书签、笔记、划线、云同步、多窗口、移动端。
- 不做"单章循环 / 读到章末自动停"（下一轮再说）。
- 不引入构建工具、框架、打包器；保持 `file://` 直接可跑。
- 不改签名/公证流程；只在 `BUILD.md` 补一段分发说明。
- 不做 PDF 版面还原（多栏、页眉页脚），沿用现有纯文本抽取。

## 4. 约束

- Electron 41，`webPreferences.contextIsolation: true`，渲染进程无 Node。
- 页面以 `file://` 加载：**不能用 ES module**（origin 为 null 会被拦），只能用普通 `<script>` 顺序加载。
- 无网络请求；持久化只能用 `localStorage`。
- 主进程 `main.js` / `preload.js` 本轮不动。
- 兼容已有书架数据（key `txt_reader_books_v1`）。

## 5. 方案

### 5.1 已排除的方案

**A. 原地增量**：继续在 `speaker.html` 里堆代码。零回归风险，但文件会到 1100+ 行；而且目录跳转绕不开改 `parseText` 的数据结构，等于把重构埋进更大的文件。

**C. Vite + 框架**：个人工具，构建链和依赖的收益抵不过复杂度，且会破坏 `file://` 直接可跑的现状。

### 5.2 选定方案：轻拆分 + 章节模型

```
speaker.html        仅保留结构与脚本/样式引用
styles.css          CSS 变量、三套主题、全部组件样式
js/reader-core.js   EB.core：解析、章节、分句、分页、位置恢复
js/speech.js        EB.speech：语音列表、朗读队列、长句与错误处理
js/ui.js            EB.ui：拖放、书架、目录/搜索面板、设置、进度条
```

加载顺序：`reader-core.js` → `speech.js` → `ui.js`，各自挂到 `window.EB`，不污染全局。HTML 里现有的 `onclick="togglePlay()"` 等内联事件全部移除，改由 `ui.js` 统一 `addEventListener`。

## 6. 数据模型

```js
Book = {
  name, format: 'txt'|'epub'|'pdf', encoding, sizeBytes,
  sentences: string[],        // 显示 + 朗读的统一单位
  sentenceChapter: Int32Array,// 每句所属章节下标，-1 表示前言/无章节
  chapters: [{ title, level, startIdx }],
  totalSentences
}
```

`chapters[i].startIdx` 指向该章第一句；章的结束位置 = 下一章 `startIdx`。跳转章节 = `jumpTo(startIdx)`，高亮和进度条沿用现有逻辑。

### 6.1 解析流程

1. **抽取**：按格式得到带边界的块。
   - EPUB：`await book.loaded.navigation` 拿 `nav.toc`；`book.spine.items` 逐项 `book.load(href)` 取 `body.textContent`。toc 条目的 `href` 去掉 `#anchor` 后与 spine 的 href 匹配（先精确匹配，失败再按文件名匹配），命中则记录该 spine 项的标题与层级；匹配不上则用 `第 N 节`。**锚点级定位不做**，章节跳到该文件第一句。
   - PDF：`pdfDoc.getOutline()` 递归展开，`dest` 为数组时取 `dest[0].num` 作为页下标，字符串时走 `pdfDoc.getDestination()` + `getPageIndex()`；记录"标题 → 页"。逐页 `getTextContent()`，保留页码边界，记录每页第一句的下标。outline 为 null 时不生成目录，面板提示"该 PDF 无内置书签"。
   - TXT：按行扫描识别标题，命中行作为章节起点；第一个标题之前的内容归入"前言"（`level: 0`）。
2. **分句**：每章内部切句后追加到全局 `sentences`，同时写 `sentenceChapter`。
3. **分页**：每 500 句一页（`PAGESIZE` 保持不变）。

### 6.2 分句规则

- 硬边界：`。！？!?；;…\n`
- 单个单位超过 `MAX_UNIT = 180` 字时二次切分：优先在最后一个 `，,、：:` 处断开，找不到就按 180 字硬切。
- 这样"一句"可能是一整段里的一个分句，换取的是索引只有一套：高亮、恢复、搜索、跳转都简单。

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

### 7.1 侧边面板（目录 + 搜索）

- `reader-header` 增加两个按钮：`☰ 目录`、`🔍 搜索`，打开同一个右侧面板（宽 280px，窄窗口时覆盖 85% 宽）。
- 面板顶部两个标签页：**目录** / **搜索**。
- 目录：按 `level` 缩进，当前章节根据 `currentIdx` 高亮；点击 `jumpTo(startIdx)`，面板保持打开。
- 搜索：输入框 + 结果列表（章节名 + 命中片段），最多 200 条；点击跳转并把目标句闪一下（临时 class）。**不做正文内 `<mark>` 常驻高亮**，避免渲染复杂度。
- 无章节时目录页显示空状态文案，按钮仍可点。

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

默认 `dark`。 `<head>` 里放一段最小内联脚本，先读 `localStorage` 写 `data-theme`，避免首屏闪白。PDF/EPUB 都是纯文本渲染，主题只作用于外壳和正文样式，不影响书籍自身排版。

## 8. 持久化

| key | 内容 |
|---|---|
| `eb_theme` | `dark` / `light` / `sepia` |
| `eb_typography` | `{fontSize, lineHeight, width}` |
| `eb_voice` | 选中的语音 name |
| `txt_reader_books_v1` | 书架，沿用；新增 `format` 字段，旧记录缺字段时按 `enc` 推断 |

恢复位置仍用句子下标 `idx`。重新解析可能改变句子总数，恢复时 `idx = Math.min(idx, totalSentences - 1)`。

## 9. 朗读健壮性

- `loadVoices()`：监听 `voiceschanged`；首次为空时最多重试 5 次（每次 400ms），仍为空则显示"系统语音未就绪，请稍后重试"。
- 选中语音按 `eb_voice` 恢复，找不到就回退第一个中文语音。
- `utter.onerror`：`interrupted` / `canceled` 直接忽略（是我们自己 cancel 造成的）；其余错误同句重试一次，再失败则跳到下一句并在状态条提示。
- 超长句已在解析阶段切到 ≤180 字，不再依赖引擎行为。

## 10. 风险与回归

主要风险是重构引入回归。每步完成后跑手工清单：

1. TXT：UTF-8 / GB18030 / Big5 各一本，编码切换后重新解码，书架恢复位置。
2. EPUB：打开、目录层级、跳章、恢复位置。
3. PDF：打开、文本顺序、恢复位置；有书签和没书签各一本。
4. 书架：按路径直接打开、文件被移动时的回退、删除。
5. 朗读：播放/暂停/继续/停止、点句跳转、全局快捷键、托盘。
6. 主题/字号：切换后刷新仍生效；三种主题下正文可读。
7. 搜索：中文、英文、无结果、跳转。

## 11. 交付顺序

1. 拆分文件 + 章节模型 + 回归基线（不改行为）。
2. 目录。
3. 主题 + 字号。
4. 搜索。
5. 朗读健壮性。
6. `BUILD.md` 补分发说明（`xattr -dr com.apple.quarantine`、隐私与安全性放行、Apple Silicon 的 ad-hoc 签名提醒）。

## 12. 留给实现者的决定

- 三套主题的具体色值和对比度微调。
- 面板/弹层的动画与具体间距。
- `PAGESIZE` 是否仍取 500（保持即可）。
- 各文件内部的函数拆分粒度。
- 用哪几本书做回归样本。
