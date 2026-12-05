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

test('恢复位置钳制在 [0, total-1]', () => {
  assert.strictEqual(core.clampIndex(5, 3), 2);
  assert.strictEqual(core.clampIndex(-1, 3), 0);
  assert.strictEqual(core.clampIndex(0, 0), 0);
});

test('TXT 章节数上限 500', () => {
  const lines = [];
  for (let i = 1; i <= 700; i++) lines.push('第' + i + '章 标题');
  const book = core.buildTxtBook(lines.join('\n'));
  assert.strictEqual(book.chapters.length, 500);
});

test('joinPdfText 中文不插空格，英文保留词间空格，hasEOL 保留换行', () => {
  assert.strictEqual(core.joinPdfText([{ str: '中' }, { str: '文' }, { str: '字' }]), '中文字');
  assert.strictEqual(core.joinPdfText([{ str: 'Hello' }, { str: 'World' }]), 'Hello World');
  assert.strictEqual(core.joinPdfText([{ str: '甲' }, { str: '乙', hasEOL: true }, { str: '丙' }]), '甲乙\n丙');
});
