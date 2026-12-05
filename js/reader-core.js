// reader-core.js - 解析、章节、分句、分页（纯函数，可在 Node 与浏览器中运行）
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.EB = root.EB || {}; root.EB.core = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  // 与旧实现逐字一致：边界字符只有这些
  const SPLIT_CHARS = '。！？!?；;\n';

  const HEADING_PATTERNS = [
    /^\s*第[0-9零一二三四五六七八九十百千万两]+[章卷回篇部节]\s*.{0,30}$/,
    /^\s*(Chapter|CHAPTER)\s+\d+\b.{0,40}$/,
    /^\s*(序章|楔子|前言|序言|后记|尾声|终章|番外)\s*.{0,20}$/,
    /^\s*\d{1,4}[、.．]\s*.{1,40}$/
  ];
  const MAX_HEADING_LEN = 40;
  const MIN_TXT_HEADINGS = 3;

  function splitSentences(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const out = [];
    let buf = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      buf += ch;
      if (SPLIT_CHARS.includes(ch)) {
        const t = buf.trim();
        if (t) out.push(t);
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  function detectTxtHeadings(lines) {
    const out = [];
    lines.forEach((line, lineIndex) => {
      const t = String(line).trim();
      if (!t || t.length > MAX_HEADING_LEN) return;
      if (HEADING_PATTERNS.some(re => re.test(t))) out.push({ title: t, lineIndex });
    });
    return out;
  }

  // blocks: [{ title: string|null, level?: number, text: string }]
  // 无 title 的块沿用前一个章节；第一个锚点之前为 -1
  function buildBookParts(blocks) {
    const sentences = [];
    const sentenceChapter = [];
    const chapters = [];
    for (const block of blocks) {
      const arr = splitSentences(block.text || '');
      const startIdx = sentences.length;
      if (block.title) {
        chapters.push({ title: block.title, level: block.level || 0, startIdx });
      }
      const chapterIdx = chapters.length - 1;
      for (const s of arr) {
        sentences.push(s);
        sentenceChapter.push(chapterIdx);
      }
    }
    return {
      sentences,
      sentenceChapter: Int32Array.from(sentenceChapter),
      chapters,
      totalSentences: sentences.length
    };
  }

  function buildTxtBook(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = raw.split('\n');
    const headings = detectTxtHeadings(lines);
    const blocks = [];

    if (headings.length < MIN_TXT_HEADINGS) {
      blocks.push({ title: null, level: 0, text: raw });
    } else {
      const firstLine = headings[0].lineIndex;
      const leadingText = lines.slice(0, firstLine).join('\n');
      if (leadingText.trim()) blocks.push({ title: '前言', level: 0, text: leadingText });
      headings.forEach((h, i) => {
        const start = h.lineIndex;
        const end = i + 1 < headings.length ? headings[i + 1].lineIndex : lines.length;
        blocks.push({ title: h.title, level: 0, text: lines.slice(start, end).join('\n') });
      });
    }

    return buildBookParts(blocks);
  }

  return { splitSentences, detectTxtHeadings, buildTxtBook };
});
