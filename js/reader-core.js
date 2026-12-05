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
  const MAX_TXT_CHAPTERS = 500;

  function splitSentences(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const out = [];
    let start = 0;
    for (let i = 0; i < raw.length; i++) {
      if (SPLIT_CHARS.includes(raw[i])) {
        const t = raw.slice(start, i + 1).trim();
        if (t) out.push(t);
        start = i + 1;
      }
    }
    const tail = raw.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  }

  // PDF 的 textContent.items：中文逐字 item 之间不能插空格，英文单词之间要保留
  function joinPdfText(items) {
    let out = '';
    for (const it of items || []) {
      const s = it && it.str != null ? String(it.str) : '';
      if (s) {
        if (out && /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(s)) out += ' ';
        out += s;
      }
      if (it && it.hasEOL) out += '\n';
    }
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
      const kept = headings.slice(0, MAX_TXT_CHAPTERS);
      const firstLine = kept[0].lineIndex;
      const leadingText = lines.slice(0, firstLine).join('\n');
      if (leadingText.trim()) blocks.push({ title: '前言', level: 0, text: leadingText });
      kept.forEach((h, i) => {
        const start = h.lineIndex;
        const end = i + 1 < kept.length ? kept[i + 1].lineIndex : lines.length;
        blocks.push({ title: h.title, level: 0, text: lines.slice(start, end).join('\n') });
      });
    }

    return buildBookParts(blocks);
  }

  function flattenToc(nodes, depth = 0) {
    const out = [];
    for (const n of nodes || []) {
      out.push({ label: n.label || n.title || '', href: n.href || '', level: depth });
      if (n.subitems && n.subitems.length) out.push(...flattenToc(n.subitems, depth + 1));
    }
    return out;
  }

  function normalizeHref(href) {
    return String(href || '').split('#')[0].replace(/^\.?\//, '').toLowerCase();
  }

  function baseName(href) {
    const s = normalizeHref(href);
    const i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function matchTocToSpine(spineHrefs, tocFlat) {
    const normSpine = (spineHrefs || []).map(normalizeHref);
    const used = new Set();
    const out = [];
    for (const entry of tocFlat || []) {
      const href = normalizeHref(entry.href);
      let idx = normSpine.indexOf(href);
      if (idx < 0) {
        const b = baseName(href);
        idx = normSpine.findIndex(s => baseName(s) === b);
      }
      if (idx < 0 || used.has(idx)) continue;
      used.add(idx);
      out.push({ label: entry.label, level: entry.level || 0, spineIndex: idx });
    }
    return out;
  }

  function flattenOutline(outline, depth = 0) {
    const out = [];
    for (const n of outline || []) {
      out.push({ title: n.title || '', dest: n.dest, level: depth });
      if (n.items && n.items.length) out.push(...flattenOutline(n.items, depth + 1));
    }
    return out;
  }

  async function mapPdfOutline(pdfDoc, outlineFlat) {
    const out = [];
    for (const entry of outlineFlat || []) {
      try {
        let ref = null;
        if (Array.isArray(entry.dest)) {
          ref = entry.dest[0];
        } else if (typeof entry.dest === 'string') {
          const dest = await pdfDoc.getDestination(entry.dest);
          if (dest) ref = dest[0];
        }
        if (!ref) continue;
        let pageIndex;
        if (typeof ref === 'number') pageIndex = ref;
        else if (typeof pdfDoc.getPageIndex === 'function') pageIndex = await pdfDoc.getPageIndex(ref);
        else pageIndex = ref.num;
        if (typeof pageIndex === 'number' && pageIndex >= 0) {
          out.push({ title: entry.title, level: entry.level || 0, pageIndex });
        }
      } catch (e) {
        // 解析不了的目标直接跳过，不影响其它章节
      }
    }
    return out;
  }

  function buildEpubBook(spineTexts, tocMapped) {
    const bySpine = new Map();
    for (const t of tocMapped || []) {
      if (!bySpine.has(t.spineIndex)) bySpine.set(t.spineIndex, t);
    }
    const blocks = (spineTexts || []).map((text, i) => {
      const t = bySpine.get(i);
      return { title: t ? t.label : null, level: t ? t.level : 0, text };
    });
    return buildBookParts(blocks);
  }

  function buildPdfBook(pageTexts, outlineMapped) {
    const byPage = new Map();
    for (const o of outlineMapped || []) {
      if (!byPage.has(o.pageIndex)) byPage.set(o.pageIndex, o);
    }
    const blocks = (pageTexts || []).map((text, i) => {
      const o = byPage.get(i);
      return { title: o ? o.title : null, level: o ? o.level : 0, text };
    });
    return buildBookParts(blocks);
  }

  function searchSentences(sentences, sentenceChapter, chapters, bookName, query, limit = 200) {
    const q = String(query == null ? '' : query).trim();
    if (!q || limit <= 0) return [];
    const needle = q.toLowerCase();
    const out = [];
    for (let i = 0; i < (sentences || []).length && out.length < limit; i++) {
      const text = sentences[i] || '';
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const start = Math.max(0, at - 20);
      const end = Math.min(text.length, at + needle.length + 20);
      const snippet = (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
      const ch = sentenceChapter[i];
      const chapterTitle = ch >= 0 && chapters[ch] ? chapters[ch].title : bookName;
      out.push({ idx: i, chapterTitle, snippet });
    }
    return out;
  }

  function pageOf(idx, pageSize = 500) {
    return Math.max(0, Math.floor((idx || 0) / (pageSize || 500)));
  }

  function clampIndex(idx, total) {
    const n = Math.max(1, Number(total) || 0);
    return Math.max(0, Math.min(Number(idx) || 0, n - 1));
  }

  return {
    splitSentences, detectTxtHeadings, buildTxtBook,
    flattenToc, matchTocToSpine, flattenOutline, mapPdfOutline,
    buildEpubBook, buildPdfBook, searchSentences, pageOf, clampIndex, joinPdfText
  };
});
