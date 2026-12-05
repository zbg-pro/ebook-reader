const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLibrary } = require('../library.js');

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eb-lib-'));
  const lib = createLibrary({ baseDir: root });
  await lib.ensure();
  return { root, lib };
}

test('导入后按 sha1 复制并生成记录', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '第一句。第二句。');
  const r = await lib.importFile(src);
  assert.ok(r.ok);
  assert.strictEqual(r.book.name, 'a.txt');
  assert.strictEqual(r.book.format, 'txt');
  const copy = path.join(root, r.book.file);
  assert.strictEqual(await fs.readFile(copy, 'utf8'), '第一句。第二句。');
  assert.strictEqual((await lib.list()).length, 1);
});

test('重复导入同一文件只保留一条记录', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '一样的内容。');
  await lib.importFile(src);
  const again = await lib.importFile(src);
  assert.strictEqual(again.deduped, true);
  assert.strictEqual((await lib.list()).length, 1);
});

test('同名不同内容保留两条且互不覆盖', async () => {
  const { root, lib } = await setup();
  const d1 = path.join(root, 'd1'); const d2 = path.join(root, 'd2');
  await fs.mkdir(d1); await fs.mkdir(d2);
  await fs.writeFile(path.join(d1, 'book.txt'), '甲。');
  await fs.writeFile(path.join(d2, 'book.txt'), '乙。');
  await lib.importFile(path.join(d1, 'book.txt'));
  await lib.importFile(path.join(d2, 'book.txt'));
  const books = await lib.list();
  assert.strictEqual(books.length, 2);
  assert.notStrictEqual(books[0].id, books[1].id);
});

test('导入后删除原文件仍能读取副本', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '副本内容。');
  const { book } = await lib.importFile(src);
  await fs.unlink(src);
  const got = await lib.readBook(book.id);
  assert.ok(got.ok);
  assert.strictEqual(got.data.toString('utf8'), '副本内容。');
});

test('索引损坏时备份并重建', async () => {
  const { root, lib } = await setup();
  await fs.writeFile(path.join(root, 'library.json'), '{坏掉的');
  const books = await lib.list();
  assert.deepStrictEqual(books, []);
  const files = await fs.readdir(root);
  assert.ok(files.some(f => f.startsWith('library.json.corrupt-')));
});

test('超过 200MB 的文件被跳过', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'big.txt');
  await fs.writeFile(src, 'x');
  const r = await lib.importFile(src, { maxBytes: 0 });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /大|limit|size/i);
});

test('meta.name 没有扩展名时自动补上', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'x.txt');
  await fs.writeFile(src, '内容。');
  const r = await lib.importFile(src, { name: '論語' });
  assert.strictEqual(r.book.name, '論語.txt');
});

test('索引损坏时从 books/ 重建', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '重建内容。');
  await lib.importFile(src);
  await fs.writeFile(path.join(root, 'library.json'), '{坏掉的');
  const books = await lib.list();
  assert.strictEqual(books.length, 1);
  assert.strictEqual(books[0].format, 'txt');
  assert.ok(books[0].file.startsWith('books/'));
});

test('索引文件丢失时也从 books/ 重建', async () => {
  const { root, lib } = await setup();
  const src = path.join(root, 'a.txt');
  await fs.writeFile(src, '重建内容。');
  await lib.importFile(src);
  await fs.unlink(path.join(root, 'library.json'));
  const books = await lib.list();
  assert.strictEqual(books.length, 1);
  assert.strictEqual(books[0].format, 'txt');
});
