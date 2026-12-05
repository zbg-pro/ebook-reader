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

test('错误处理结果：重试一次后跳过', () => {
  assert.strictEqual(speech.errorOutcome('synthesis-failed', false), 'retry');
  assert.strictEqual(speech.errorOutcome('synthesis-failed', true), 'skip');
  assert.strictEqual(speech.errorOutcome('interrupted', false), 'ignore');
  assert.strictEqual(speech.errorOutcome('not-allowed', false), 'skip');
});
