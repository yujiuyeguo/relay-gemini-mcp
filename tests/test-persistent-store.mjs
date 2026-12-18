import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore } from '../companion/persistent-store.mjs';

const moduleUrl = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../companion/persistent-store.mjs'),
).href;

function makeTempDir(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'persistent-store-test-'));
  const stores = [];
  t.after(() => {
    for (const store of stores) {
      try {
        store.close();
      } catch {
        // Best-effort cleanup for stores already closed or invalidated.
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    dir: path.join(root, 'store'),
    open(target) {
      const store = openStore(target);
      stores.push(store);
      return store;
    },
  };
}

function childSource(dir, alias) {
  return `
    import { openStore } from ${JSON.stringify(moduleUrl)};
    const store = openStore(${JSON.stringify(dir)});
    const ok = store.claim(${JSON.stringify(alias)});
    process.stdout.write(JSON.stringify({ ok, pid: process.pid }) + "\\n");
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      if (chunk.includes("release")) {
        store.release(${JSON.stringify(alias)});
        store.close();
        process.stdout.write("released\\n");
        process.stdin.end();
      }
    });
    process.stdin.resume();
  `;
}

async function startClaimChild(dir, alias) {
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', childSource(dir, alias)],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const rl = createInterface({ input: child.stdout });
  const firstLine = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`child did not respond in time: ${stderr}`));
    }, 5000);
    rl.once('line', (line) => {
      clearTimeout(timer);
      resolve(line);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `child exited before responding (code=${code}, signal=${signal}): ${stderr}`,
        ),
      );
    });
  });

  const result = JSON.parse(firstLine);
  return {
    child,
    rl,
    result,
    async releaseAndClose() {
      child.stdin.write('release\n');
      child.stdin.end();
      await once(child, 'exit');
      rl.close();
    },
    async killAndWait() {
      child.kill('SIGKILL');
      await once(child, 'exit');
      rl.close();
    },
  };
}

test('memory store supports jobs and bindings', () => {
  const store = openStore(':memory:');
  assert.equal(store.getJob('missing'), null);
  assert.equal(store.getBinding('missing'), null);
  assert.deepEqual(store.listJobs(), []);
  assert.deepEqual(store.listBindings(), []);

  const job = { id: 'j1', state: 'queued', nested: { attempts: 0, tags: ['a'] } };
  store.putJob(job);
  assert.deepEqual(store.getJob('j1'), job);

  store.putJob({ ...job, state: 'done' });
  assert.equal(store.getJob('j1').state, 'done');
  assert.deepEqual(store.listJobs(), [{ ...job, state: 'done' }]);
  assert.equal(store.deleteJob('j1'), true);
  assert.equal(store.deleteJob('j1'), false);
  assert.equal(store.getJob('j1'), null);

  store.putBinding('alias', 'https://example.test/conversation/1');
  assert.equal(
    store.getBinding('alias'),
    'https://example.test/conversation/1',
  );
  store.putBinding('alias', 'https://example.test/conversation/2');
  assert.deepEqual(store.listBindings(), [
    { name: 'alias', conversation: 'https://example.test/conversation/2' },
  ]);
  assert.equal(store.deleteBinding('alias'), true);
  assert.equal(store.deleteBinding('alias'), false);
  assert.equal(store.getBinding('alias'), null);

  store.close();
  store.close();
  assert.throws(() => store.getJob('j1'), /closed/);
});

test('file store persists jobs and bindings across reopen', (t) => {
  const { dir, open } = makeTempDir(t);

  const first = open(dir);
  assert.equal((statSync(dir).mode & 0o777), 0o700);
  assert.equal((statSync(path.join(dir, 'store.db')).mode & 0o777), 0o600);

  first.putJob({ id: 'job-a', payload: { text: 'hello', count: 3 } });
  first.putJob({ id: 'job-b', payload: null });
  first.putBinding('primary', 'https://example.test/a');
  first.putBinding('secondary', 'https://example.test/b');
  assert.equal(first.claim('worker'), true);
  first.close();

  const reopened = open(dir);
  assert.deepEqual(reopened.getJob('job-a'), {
    id: 'job-a',
    payload: { text: 'hello', count: 3 },
  });
  assert.deepEqual(reopened.getJob('job-b'), { id: 'job-b', payload: null });
  assert.deepEqual(
    reopened.listJobs().map((job) => job.id),
    ['job-a', 'job-b'],
  );
  assert.equal(reopened.getBinding('primary'), 'https://example.test/a');
  assert.deepEqual(reopened.listBindings(), [
    { name: 'primary', conversation: 'https://example.test/a' },
    { name: 'secondary', conversation: 'https://example.test/b' },
  ]);
  // Closing the previous handle released its claim.
  assert.equal(reopened.claim('worker'), true);

  assert.equal(reopened.deleteJob('job-a'), true);
  assert.equal(reopened.deleteBinding('primary'), true);
  reopened.close();

  const third = open(dir);
  assert.equal(third.getJob('job-a'), null);
  assert.deepEqual(third.listJobs().map((job) => job.id), ['job-b']);
  assert.equal(third.getBinding('primary'), null);
  assert.equal(third.listBindings().length, 1);
  third.close();
});

test('store validates absolute path and rejects symlinks', (t) => {
  const { root, dir } = makeTempDir(t);

  assert.throws(() => openStore('relative/path'), /absolute/);

  const realDir = path.join(root, 'real');
  const linkedDir = path.join(root, 'linked');
  openStore(realDir).close();
  symlinkSync(realDir, linkedDir);
  assert.throws(() => openStore(linkedDir), /symbolic link/);

  const dbDir = path.join(root, 'db-link-dir');
  openStore(dbDir).close();
  const dbPath = path.join(dbDir, 'store.db');
  const victim = path.join(root, 'victim.txt');
  writeFileSync(victim, 'untouched', { mode: 0o600 });
  rmSync(dbPath);
  symlinkSync(victim, dbPath);
  assert.throws(() => openStore(dbDir), /symbolic link/);
  assert.equal(statSync(victim).size, 'untouched'.length);

  const existing = path.join(root, 'existing');
  openStore(existing).close();
  chmodSync(existing, 0o755);
  openStore(existing).close();
  assert.equal((lstatSync(existing).mode & 0o777), 0o700);
});

test('claims are mutually exclusive across processes and crash-recoverable', async (t) => {
  const { dir, open } = makeTempDir(t);
  const store = open(dir);

  const child = await startClaimChild(dir, 'alias');
  assert.equal(child.result.ok, true);
  assert.equal(store.claim('alias'), false);
  assert.equal(store.claim('other'), true);
  await child.releaseAndClose();

  assert.equal(store.claim('alias'), true);
  store.release('alias');
  assert.equal(store.claim('alias'), true);
  store.release('alias');

  const crashed = await startClaimChild(dir, 'alias');
  assert.equal(crashed.result.ok, true);
  assert.equal(store.claim('alias'), false);
  await crashed.killAndWait();

  assert.equal(store.claim('alias'), true);
  store.release('alias');
});

test('same-process handles enforce claims and close releases only own locks', (t) => {
  const { dir, open } = makeTempDir(t);
  const a = open(dir);
  const b = open(dir);

  assert.equal(a.claim('shared'), true);
  assert.equal(a.claim('shared'), true);
  assert.equal(b.claim('shared'), false);
  assert.equal(a.claim('second'), true);

  a.close();
  assert.equal(b.claim('shared'), true);
  assert.equal(b.claim('second'), true);
  b.release('second');
  assert.throws(() => a.claim('second'), /closed/);
});
