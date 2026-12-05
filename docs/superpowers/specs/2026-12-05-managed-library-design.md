# 托管书库、目录导入与公版抓取 设计

- 日期：2026-12-05
- 状态：待评审
- 2026-12-05 更新：在线下载 / 公版抓取已按用户要求移除，仅保留托管书库与本地导入。
- 目标仓库：`zbg-pro/ebook-reader`
- 基线：`master`（`8e670a7`）

## 1. 背景与问题

书架点击后回退到文件选择框，根因不是沙盒，也不是打包：

- 书架记录存的是**原始文件绝对路径** `b.path`；
- 打包未开启 App Sandbox，asar 默认开启；dev 与打包版共用 `~/Library/Application Support/ebook-reader`；
- 失败只有两种：旧记录没有 `path`，或原文件被移动/删除。

用户要求：点击书架直接进入阅读；应用自己保管书；书库目录不能放进 `.app` 包内。

## 2. 目标

1. **托管书库**：导入时复制到 `~/Library/Application Support/ebook-reader/books/`，按内容 SHA-1 命名，书架不再依赖绝对路径。
2. **目录导入**：扫描文件夹，识别 txt/epub/pdf，去重后复制入库。
3. **公版抓取**（CLI）：Gutendex（Gutenberg）/ Wikisource / ctext，允许自动翻页与章节抓取。
4. **单页提取**：给一个 URL，抓当前页、抽正文、存 TXT，并导入书架。
5. **合并**：把多页抽取结果按顺序合并为一本 TXT。
6. **网络书区**：统一放在 `~/data/ebook-net/`，与 `.app` 和应用数据目录分开，结果导入书架后单独分组。
7. **本迭代只输出 TXT**；EPUB 留到下一轮（已有 JSZip）。

## 3. 非目标

- **不做任意站点的通用自动翻页/整本爬取**。
- 不绕过登录、付费墙、验证码、设备风控、robots.txt。
- 不抓取明确禁止转载或付费的内容。
- 不自动镜像论坛连载；论坛内容只支持“单页提取 + 手动逐页 + 合并”。
- 不保留旧书架；旧数据备份后忽略，用户自行重新导入。
- 本迭代不做 EPUB 生成。

## 4. 合规边界

- 自动翻页仅限：`gutendex.com`（Gutenberg 公版）、Wikisource API（公版/CC）、ctext（公版）。
- 单页提取：界面需勾选“我确认有权保存此内容”；工具不判断版权，用户对来源负责。
- 每站点限速（默认 1 请求/秒），请求带明确 User-Agent，遵守 robots.txt。
- 新增站点适配器必须提供授权依据或公有领域证明。

## 5. 文件布局

```
~/Library/Application Support/ebook-reader/
├── library.json          # 托管书库索引
└── books/
    └── <sha1>.<ext>

~/data/ebook-net/          # 网络抓取区（用户指定，独立于 .app）
└── <source>/<slug>/
    ├── book.txt
    └── meta.json          # 来源 URL、许可、抓取时间、章节列表

<repo>/scripts/fetch/      # CLI，不进 Electron 运行时
```

## 6. 数据模型

`library.json`：

```json
{
  "version": 1,
  "books": [
    {
      "id": "<sha1>",
      "file": "books/<sha1>.txt",
      "name": "书名",
      "format": "txt",
      "source": "local | gutenberg | wikisource | ctext | url",
      "sourceUrl": "",
      "license": "",
      "size": 0,
      "addedAt": 0,
      "lastRead": 0,
      "idx": 0,
      "total": 0
    }
  ]
}
```

- 阅读位置仍用句子下标 `idx/total`，切句规则未变，语义稳定。
- 写入用“临时文件 + rename”原子替换，避免半写损坏。
- 旧 `localStorage`（`txt_reader_books_v1`）首次启动时复制到 `txt_reader_books_v1_backup`，随后不再读取；书架只以 `library.json` 为准。

## 7. 主进程接口

新增 `library.js`（主进程）：

- `importFile(srcPath)` → `{ok, book}`：算 SHA-1，已存在则复用，否则复制到 `books/`。
- `importFolder(dir)` → `{ok, imported, skipped, failed}`：递归扫描 `.txt/.epub/.pdf`，单文件上限 200MB，超限跳过并报告。
- `listLibrary()` → `Book[]`。
- `removeBook(id, deleteFile)`。
- `updateProgress(id, idx, total)`。
- `savePage({url, title, text, licenseAck})`：写 `~/data/ebook-net/url/<slug>/book.txt` + `meta.json`，再调用 `importFile`。
- `importNetDir()`：扫描 `~/data/ebook-net/**/book.txt` 导入。

所有路径由主进程计算，渲染进程不传任意绝对路径。

## 8. 单页提取

- 主进程 `net:fetch-page(url)`：`fetch` 带 UA、15s 超时、最多 3 次重定向、只允许 http/https；返回 `{html, finalUrl}`。
- 渲染进程用 `DOMParser` 解析，启发式抽取：
  1. 移除 `script/style/nav/header/footer/aside/form`；
  2. 统计候选容器的段落文字量，取 `p` 文本最长的容器；
  3. 保留段落换行，输出纯文本。
- 预览后确认保存；只保存**当前页**，不自动翻页。
- 网页正文里的章节分页由用户逐页提取，再用“合并”拼接。

## 9. 合并

- 输入：`~/data/ebook-net/url/<slug>/pages/*.txt`（或用户选中的多个 TXT）。
- 按文件名自然排序，段间加空行，输出 `book.txt` + `meta.json`。
- 不做去重/改写，避免破坏原文。

## 10. CLI（`scripts/fetch/`）

```
npm run fetch -- gutenberg --search "红楼梦" --lang zh --list
npm run fetch -- gutenberg --pick 12345
npm run fetch -- wikisource --page "红楼梦" --lang zh
npm run fetch -- ctext --book lunyu
npm run fetch -- url "https://example.com/article"
npm run fetch -- merge ~/data/ebook-net/url/<slug>
```

- Gutenberg：Gutendex 搜索/详情 → 下载 `text/plain` → 写 `book.txt`。
- Wikisource：MediaWiki API 取页面 → 清洗 HTML → TXT。
- ctext：按书目取章节 → 合并。
- 全部限速、记录来源与许可；默认输出 `~/data/ebook-net/<source>/<slug>/`。
- CLI 只写文件，不直接改 `library.json`；应用“导入网络书区”负责入库。

## 11. 界面

- 书架只显示**托管书库**（单一列表）。
- 按钮：`导入文件`、`导入文件夹`、`导入网络书区`、`从网址保存`。
- “从网址保存”弹窗：URL、标题（可编辑）、正文预览、`我确认有权保存此内容` 勾选、保存。
- **“公版书”弹窗**：选择源（Gutenberg / Wikisource）、关键词、语言 → 结果列表（书名/作者/语言/下载量）→ 每行“预览”/“下载入库”。
  - 预览：抓正文，显示前 2000 字，不写盘。
  - 下载：抓全文 → 写 `~/data/ebook-net/<source>/<slug>/` → 导入书架。
- 抓取结果入库后 `source` 标记来源，书架显示来源标签。

## 12. 风险

- 抽取启发式对少数站点不准：先做通用规则，失败时允许用户手动编辑预览文本再保存。
- 旧书架移除：旧记录不再读取，用户需要重新导入旧书；首次启动留一份 `txt_reader_books_v1_backup` 备份。
- 书籍复制带来磁盘占用：文本类通常很小；PDF/EPUB 单文件超 200MB 跳过。
- 网络抓取受站点改版影响：适配器集中在 CLI，便于单独修。

## 13. 交付顺序

1. 托管书库（主进程 + library.json + 书架直开 + 导入文件/文件夹）。
2. 旧书架清理（备份后忽略）。
3. 网络书区导入。
4. 单页提取 + 预览保存。
5. 合并多页。
6. CLI：Gutendex → Wikisource → ctext（`--list` / `--pick` 两步）。
7. 应用内公版书搜索、预览与下载。
8. EPUB 输出（下一迭代）。

## 14. 留给实现者的决定

- 抽取启发式的具体阈值与兜底。
- 书库列表的排序与分页。
- CLI 的并发与重试参数。
- 来源标签的文案与图标。
