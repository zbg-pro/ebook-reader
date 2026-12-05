// library.js - 托管书库：复制入库、SHA-1 去重与索引
const fs = require('node:fs/promises');
const fssync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const SUPPORTED = new Set(['.txt', '.epub', '.pdf']);

function normalizeName(name, ext) {
  const n = String(name || 'untitled');
  return n.toLowerCase().endsWith(ext) ? n : n + ext;
}

function createLibrary({ baseDir }) {
  const booksDir = path.join(baseDir, 'books');
  const indexPath = path.join(baseDir, 'library.json');
  let chain = Promise.resolve();

  // 所有会写索引的操作串行化，避免并发覆盖
  function serialize(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }

  async function ensure() {
    await fs.mkdir(booksDir, { recursive: true });
  }

  async function readIndex() {
    try {
      const raw = await fs.readFile(indexPath, 'utf8');
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.books)) return { version: 1, books: [] };
      return data;
    } catch (e) {
      if (e.code === 'ENOENT') {
        const books = await rebuildFromBooks();
        if (books.length) {
          const data = { version: 1, books };
          await writeIndex(data);
          return data;
        }
        return { version: 1, books: [] };
      }
      if (!(e instanceof SyntaxError)) throw e;
      try { await fs.rename(indexPath, indexPath + '.corrupt-' + Date.now()); } catch (e2) {}
      const books = await rebuildFromBooks();
      const data = { version: 1, books };
      if (books.length) await writeIndex(data);
      return data;
    }
  }

  async function rebuildFromBooks() {
    let entries = [];
    try {
      entries = await fs.readdir(booksDir, { withFileTypes: true });
    } catch (e) {
      return [];
    }
    const books = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED.has(ext)) continue;
      const id = path.basename(entry.name, ext);
      let size = 0;
      try { size = (await fs.stat(path.join(booksDir, entry.name))).size; } catch (e) {}
      books.push({
        id,
        file: 'books/' + entry.name,
        name: entry.name,
        format: ext.slice(1),
        source: 'recovered',
        sourceUrl: '',
        license: '',
        size,
        addedAt: Date.now(),
        lastRead: 0,
        idx: 0,
        total: 0
      });
    }
    return books;
  }

  async function writeIndex(data) {
    const tmp = indexPath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, indexPath);
  }

  function sha1File(p) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha1');
      const stream = fssync.createReadStream(p);
      stream.on('data', d => hash.update(d));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  async function walkFiles(dir, visit) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) await walkFiles(p, visit);
      else if (entry.isFile()) await visit(p);
    }
  }

  async function importIntoIndex(index, srcPath, meta = {}) {
    const stat = await fs.stat(srcPath);
    if (!stat.isFile()) return { ok: false, error: 'not a file' };
    const ext = path.extname(srcPath).toLowerCase();
    if (!SUPPORTED.has(ext)) return { ok: false, error: 'unsupported format: ' + ext };
    const maxBytes = meta.maxBytes == null ? DEFAULT_MAX_BYTES : meta.maxBytes;
    if (stat.size > maxBytes) return { ok: false, error: 'file too large (limit ' + maxBytes + ' bytes)' };

    const id = await sha1File(srcPath);
    const rel = 'books/' + id + ext;
    const dest = path.join(baseDir, rel);
    const existing = index.books.find(b => b.id === id);
    if (existing) {
      try { await fs.access(dest); } catch (e) { await fs.copyFile(srcPath, dest); }
      return { ok: true, deduped: true, book: existing };
    }

    await fs.copyFile(srcPath, dest);
    const book = {
      id,
      file: rel,
      name: normalizeName(meta.name || path.basename(srcPath), ext),
      format: ext.slice(1),
      source: meta.source || 'local',
      sourceUrl: meta.sourceUrl || '',
      license: meta.license || '',
      size: stat.size,
      addedAt: Date.now(),
      lastRead: 0,
      idx: 0,
      total: 0
    };
    index.books.unshift(book);
    return { ok: true, deduped: false, book };
  }

  async function importFileUnlocked(srcPath, meta = {}) {
    try {
      const index = await readIndex();
      const r = await importIntoIndex(index, srcPath, meta);
      if (r.ok && !r.deduped) await writeIndex(index);
      return r;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function importFile(srcPath, meta) {
    return serialize(() => importFileUnlocked(srcPath, meta));
  }

  function importFolder(dir) {
    return serialize(async () => {
      const result = { imported: 0, deduped: 0, skipped: 0, failed: [], books: [] };
      const index = await readIndex();
      await walkFiles(dir, async (p) => {
        const ext = path.extname(p).toLowerCase();
        if (!SUPPORTED.has(ext)) { result.skipped++; return; }
        try {
          const r = await importIntoIndex(index, p);
          if (r.ok) {
            if (r.deduped) result.deduped++;
            else { result.imported++; result.books.push(r.book); }
          } else {
            result.failed.push({ file: p, error: r.error });
          }
        } catch (e) {
          result.failed.push({ file: p, error: e.message });
        }
      });
      if (result.imported > 0) await writeIndex(index);
      return result;
    });
  }

  function list() {
    return serialize(async () => {
      const index = await readIndex();
      return index.books.slice().sort((a, b) =>
        (b.lastRead || 0) - (a.lastRead || 0) || (b.addedAt || 0) - (a.addedAt || 0));
    });
  }

  async function readBook(id) {
    const index = await readIndex();
    const book = index.books.find(b => b.id === id);
    if (!book) return { ok: false, error: 'not found' };
    try {
      const data = await fs.readFile(path.join(baseDir, book.file));
      return { ok: true, name: book.name, data };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function remove(id, deleteFile = true) {
    return serialize(async () => {
      const index = await readIndex();
      const i = index.books.findIndex(b => b.id === id);
      if (i < 0) return { ok: false, error: 'not found' };
      const [book] = index.books.splice(i, 1);
      await writeIndex(index);
      if (deleteFile) {
        try { await fs.unlink(path.join(baseDir, book.file)); } catch (e) {}
      }
      return { ok: true };
    });
  }

  function updateProgress(id, idx, total) {
    return serialize(async () => {
      const index = await readIndex();
      const book = index.books.find(b => b.id === id);
      if (!book) return { ok: false, error: 'not found' };
      book.idx = Number(idx) || 0;
      book.total = Number(total) || 0;
      book.lastRead = Date.now();
      await writeIndex(index);
      return { ok: true };
    });
  }

  return {
    ensure,
    importFile,
    importFolder,
    list,
    readBook,
    remove,
    updateProgress
  };
}

module.exports = { createLibrary };
