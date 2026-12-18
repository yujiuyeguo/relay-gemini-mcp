import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

const DB_FILE = 'store.db';
const BUSY_TIMEOUT_MS = 5000;

function assertNoSymlinkComponents(target) {
  const resolved = path.resolve(target);
  const { root } = path.parse(resolved);
  let current = root;

  for (const part of resolved.slice(root.length).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    let stats;
    try {
      stats = lstatSync(current);
    } catch (err) {
      if (err && err.code === 'ENOENT') break;
      throw err;
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use symbolic link: ${current}`);
    }
  }
}

function prepareDirectory(dir) {
  if (!path.isAbsolute(dir)) {
    throw new TypeError('Store directory must be an absolute path');
  }

  const resolved = path.resolve(dir);
  assertNoSymlinkComponents(resolved);

  let exists = true;
  try {
    const stats = lstatSync(resolved);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use symbolic link: ${resolved}`);
    }
    if (!stats.isDirectory()) {
      throw new Error(`Store path is not a directory: ${resolved}`);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      exists = false;
    } else {
      throw err;
    }
  }

  if (!exists) {
    mkdirSync(resolved, { recursive: true, mode: 0o700 });
  }
  chmodSync(resolved, 0o700);

  const dbPath = path.join(resolved, DB_FILE);
  let dbExists = true;
  try {
    const stats = lstatSync(dbPath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use symbolic link: ${dbPath}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Store database path is not a file: ${dbPath}`);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      dbExists = false;
    } else {
      throw err;
    }
  }

  if (!dbExists) {
    const fd = openSync(dbPath, 'wx', 0o600);
    closeSync(fd);
  }
  chmodSync(dbPath, 0o600);

  return { dir: resolved, dbPath };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function assertJob(job) {
  if (
    job === null ||
    typeof job !== 'object' ||
    Array.isArray(job) ||
    Object.getPrototypeOf(job) !== Object.prototype
  ) {
    throw new TypeError('Job must be a plain JSON object');
  }
  if (!Object.hasOwn(job, 'id') || job.id === null || job.id === undefined) {
    throw new TypeError('Job must have an id');
  }
}

export function openStore(dir) {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new TypeError('Store directory must be a non-empty string');
  }
  if (dir.includes('\0')) {
    throw new TypeError('Store directory must not contain NUL bytes');
  }

  const memory = dir === ':memory:';
  let dbPath = null;
  if (!memory) {
    const prepared = prepareDirectory(dir);
    dbPath = prepared.dbPath;
  }

  const db = new DatabaseSync(memory ? ':memory:' : dbPath);
  const owner = randomUUID();
  let closed = false;

  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bindings (
        name TEXT PRIMARY KEY,
        conversation TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS locks (
        name TEXT PRIMARY KEY,
        pid INTEGER NOT NULL,
        owner TEXT NOT NULL
      );
    `);
    if (!memory) {
      chmodSync(dbPath, 0o600);
    }
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore cleanup failure while preserving the original error.
    }
    throw err;
  }

  function ensureOpen() {
    if (closed) {
      throw new Error('Store is closed');
    }
    return db;
  }

  function transaction(fn) {
    const connection = ensureOpen();
    connection.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(connection);
      connection.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        connection.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure while preserving the original error.
      }
      throw err;
    }
  }

  return {
    getJob(id) {
      const connection = ensureOpen();
      if (id === null || id === undefined) return null;
      const row = connection
        .prepare('SELECT data FROM jobs WHERE id = ?')
        .get(String(id));
      return row ? JSON.parse(row.data) : null;
    },

    putJob(job) {
      const connection = ensureOpen();
      assertJob(job);
      const id = String(job.id);
      const data = JSON.stringify(job);
      connection
        .prepare(
          `INSERT INTO jobs (id, data) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
        )
        .run(id, data);
      return job;
    },

    listJobs() {
      const connection = ensureOpen();
      return connection
        .prepare('SELECT data FROM jobs ORDER BY rowid')
        .all()
        .map((row) => JSON.parse(row.data));
    },

    deleteJob(id) {
      const connection = ensureOpen();
      if (id === null || id === undefined) return false;
      const result = connection
        .prepare('DELETE FROM jobs WHERE id = ?')
        .run(String(id));
      return Number(result.changes) > 0;
    },

    getBinding(name) {
      const connection = ensureOpen();
      if (typeof name !== 'string') return null;
      const row = connection
        .prepare('SELECT conversation FROM bindings WHERE name = ?')
        .get(name);
      return row ? row.conversation : null;
    },

    putBinding(name, url) {
      const connection = ensureOpen();
      if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError('Binding name must be a non-empty string');
      }
      if (typeof url !== 'string') {
        throw new TypeError('Binding URL must be a string');
      }
      connection
        .prepare(
          `INSERT INTO bindings (name, conversation) VALUES (?, ?)
           ON CONFLICT(name) DO UPDATE SET conversation = excluded.conversation`,
        )
        .run(name, url);
      return url;
    },

    listBindings() {
      const connection = ensureOpen();
      return connection
        .prepare('SELECT name, conversation FROM bindings ORDER BY name')
        .all()
        .map((row) => ({ name: row.name, conversation: row.conversation }));
    },

    deleteBinding(name) {
      const connection = ensureOpen();
      if (typeof name !== 'string') return false;
      const result = connection
        .prepare('DELETE FROM bindings WHERE name = ?')
        .run(name);
      return Number(result.changes) > 0;
    },

    claim(name) {
      ensureOpen();
      if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError('Claim name must be a non-empty string');
      }
      return transaction((connection) => {
        const existing = connection
          .prepare('SELECT pid, owner FROM locks WHERE name = ?')
          .get(name);
        if (existing) {
          if (existing.pid === process.pid && existing.owner === owner) {
            return true;
          }
          if (isProcessAlive(existing.pid)) {
            return false;
          }
          connection
            .prepare(
              'UPDATE locks SET pid = ?, owner = ? WHERE name = ?',
            )
            .run(process.pid, owner, name);
          return true;
        }
        connection
          .prepare(
            'INSERT INTO locks (name, pid, owner) VALUES (?, ?, ?)',
          )
          .run(name, process.pid, owner);
        return true;
      });
    },

    release(name) {
      const connection = ensureOpen();
      if (typeof name !== 'string') return false;
      const result = connection
        .prepare('DELETE FROM locks WHERE name = ? AND owner = ?')
        .run(name, owner);
      return Number(result.changes) > 0;
    },

    close() {
      if (closed) return;
      try {
        db.prepare('DELETE FROM locks WHERE owner = ?').run(owner);
      } finally {
        closed = true;
        db.close();
      }
    },
  };
}
