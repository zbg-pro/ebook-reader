// speech.js - 长句切分与朗读错误分类（纯函数，可在 Node 与浏览器中运行）
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.EB = root.EB || {}; root.EB.speech = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const SOFT_BREAK = '，,、：:';

  // 超过 maxLen 的句子按标点切成多段；找不到标点就硬切。
  // 拼回后与原文完全一致，句子下标不变。
  function splitForSpeech(text, maxLen = 180) {
    const s = String(text == null ? '' : text);
    if (!s) return [];
    if (s.length <= maxLen) return [s];

    const parts = [];
    let rest = s;
    const lower = Math.floor(maxLen * 0.5);
    while (rest.length > maxLen) {
      let cut = maxLen;
      for (let i = maxLen - 1; i >= lower; i--) {
        if (SOFT_BREAK.includes(rest[i])) { cut = i + 1; break; }
      }
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) parts.push(rest);
    return parts;
  }

  function classifyError(error) {
    const e = String(error == null ? '' : error).toLowerCase();
    if (e === 'interrupted' || e === 'canceled' || e === 'cancelled') return 'ignore';
    if (['synthesis-failed', 'synthesis-unavailable', 'audio-busy', 'audio-hardware',
         'network', 'language-unavailable', 'voice-unavailable'].includes(e)) return 'retry';
    return 'advance';
  }

  // 同句只重试一次；重试后仍失败就跳过
  function errorOutcome(error, alreadyRetried) {
    const action = classifyError(error);
    if (action === 'ignore') return 'ignore';
    if (action === 'retry' && !alreadyRetried) return 'retry';
    return 'skip';
  }

  return { splitForSpeech, classifyError, errorOutcome };
});
