const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'speaker.html'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('样式外链且不再有内联 style 块', () => {
  assert.match(html, /<link[^>]+href="styles\.css"/);
  assert.doesNotMatch(html, /<style[\s>]/);
});

test('脚本按 core → speech → ui 顺序加载', () => {
  const iCore = html.indexOf('js/reader-core.js');
  const iSpeech = html.indexOf('js/speech.js');
  const iUi = html.indexOf('js/ui.js');
  assert.ok(iCore > -1 && iSpeech > iCore && iUi > iSpeech);
});

test('打包白名单包含新资源', () => {
  assert.ok(pkg.build.files.includes('styles.css'));
  assert.ok(pkg.build.files.includes('js/**/*'));
});

test('监听 voiceschanged 而不是拼错的 onvoicechanged', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'js/ui.js'), 'utf8');
  assert.match(ui, /onvoiceschanged\s*=|addEventListener\(\s*['"]voiceschanged['"]/);
  assert.doesNotMatch(ui, /onvoicechanged\s*=/);
});

test('打包白名单覆盖主进程新入口', () => {
  assert.ok(pkg.build.files.includes('library.js'));
});

test('不再暴露按绝对路径读取的 IPC', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(main, /read-file-by-path/);
});
