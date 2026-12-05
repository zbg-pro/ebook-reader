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
