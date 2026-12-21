import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { revision } from './workspace.mjs';

const CAPTURE_POLICY = 'xpeed-ui-explorer-isolated-v1';
const RETRY_DELAY = 60_000;
const CAPTURE_READY = `(async () => {
  const deadline = performance.now() + 12000;
  do {
    if (window.__UI_EXPLORER_ERROR__ != null) {
      throw Error(String(window.__UI_EXPLORER_ERROR__));
    }
    if (window.__UI_EXPLORER_READY__ === true && document.fonts.status === 'loaded') {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (performance.now() < deadline);
  throw Error('The preview did not finish mounting and loading fonts within 12 seconds.');
})()`;

function regularFile(file) {
  try {
    const stats = fs.lstatSync(file);
    return stats.isFile() && stats.size > 0 ? stats : null;
  } catch {
    return null;
  }
}

function rendererCommand(cli, ...args) {
  return new Promise((resolve, reject) => {
    execFile(cli, ['--session', 'xpeed-ui-explorer', '--json', ...args], {
      windowsHide: true,
      timeout: 25_000,
      maxBuffer: 1_000_000,
    }, (error, stdout) => {
      try {
        const result = JSON.parse(stdout);
        if (result.success) resolve(result.data);
        else reject(Error(result.error ?? 'Thumbnail renderer failed.'));
      } catch {
        reject(error ?? Error('Invalid renderer response.'));
      }
    });
  });
}

function previewUrl(origin, item) {
  const target = new URL('/ui-explorer/preview.html', origin);
  if (item.kind === 'component') target.searchParams.set('name', item.name);
  else target.searchParams.set('scenario', item.scenario ?? item.id);
  return target.href;
}

// The gallery loads cached images and shares a single browser across capture jobs.
export function createThumbnails(cacheDir, origin, { runCommand, now = Date.now } = {}) {
  const directory = path.resolve(cacheDir);
  const cli = process.env.AGENT_BROWSER_CLI ?? path.join(
    os.homedir(), 'AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe',
  );
  const command = runCommand ?? ((...args) => rendererCommand(cli, ...args));
  const pending = new Map();
  const failures = new Map();
  let queue = Promise.resolve();
  let closeTask;
  let rendererStarted = false;

  const keyFor = (item, width, sourceRevision) =>
    revision(JSON.stringify([CAPTURE_POLICY, item, width, sourceRevision]));
  const latestFor = (item, width) => path.join(directory,
    'latest-' + revision(JSON.stringify([CAPTURE_POLICY, item.kind, item.id, width])) + '.json');

  function lastCapture(item, width) {
    try {
      const manifest = latestFor(item, width);
      if (!regularFile(manifest)) return null;
      const { file: basename } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (!/^[a-f0-9]{64}\.png$/.test(basename)) return null;
      const file = path.join(directory, basename);
      return regularFile(file) ? file : null;
    } catch {
      return null;
    }
  }

  function remember(item, width, file) {
    const previous = lastCapture(item, width);
    if (previous === file) return;
    if (previous && regularFile(previous)?.mtimeMs > regularFile(file)?.mtimeMs) return;
    const manifest = latestFor(item, width);
    const temporary = manifest + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({ file: path.basename(file) }));
      fs.renameSync(temporary, manifest);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  function recentlyFailed(key) {
    const failure = failures.get(key);
    return failure !== undefined && now() - failure < RETRY_DELAY;
  }

  return {
    state(item, width, sourceRevision) {
      const key = keyFor(item, width, sourceRevision);
      const file = path.join(directory, key + '.png');
      if (regularFile(file)) {
        remember(item, width, file);
        return { file, fresh: true, status: 'ready' };
      }
      const job = pending.get(key);
      return {
        file: lastCapture(item, width),
        fresh: false,
        status: recentlyFailed(key) ? 'failed' : job?.phase ?? 'idle',
        position: job ? [...pending.keys()].indexOf(key) + 1 : undefined,
      };
    },

    async get(item, width, sourceRevision) {
      const key = keyFor(item, width, sourceRevision);
      const file = path.join(directory, key + '.png');
      if (regularFile(file)) {
        remember(item, width, file);
        return file;
      }
      if (closeTask) throw Object.assign(Error('Thumbnail renderer is closing.'), { status: 503 });
      if (recentlyFailed(key)) {
        throw Object.assign(Error('Preview capture failed. Reload later to retry.'), { status: 503 });
      }
      if (pending.has(key)) return pending.get(key).task;
      if (!runCommand && !fs.existsSync(cli)) {
        failures.set(key, now());
        throw Object.assign(Error('Thumbnail renderer unavailable. Set AGENT_BROWSER_CLI.'), { status: 503 });
      }

      const job = { phase: 'queued' };
      job.task = queue.then(async () => {
        if (closeTask) throw Error('Thumbnail renderer is closing.');
        job.phase = 'rendering';
        fs.mkdirSync(directory, { recursive: true });
        const heights = { 1440: 900, 768: 1024, 390: 844 };
        const temporary = path.join(directory, '.rendering-' + randomUUID() + '.png');
        try {
          rendererStarted = true;
          await command('set', 'viewport', String(width), String(heights[width] ?? 844));
          await command('open', previewUrl(origin, item));
          const readiness = await command('eval', CAPTURE_READY);
          if (readiness?.result !== true) throw Error('The preview did not report readiness.');
          await command('screenshot', temporary);
          if (!regularFile(temporary)) throw Error('The renderer did not write a preview.');
          fs.renameSync(temporary, file);
          remember(item, width, file);
          failures.delete(key);
          return file;
        } catch (error) {
          failures.set(key, now());
          throw error;
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      }).finally(() => pending.delete(key));
      pending.set(key, job);
      queue = job.task.catch(() => {});
      return job.task;
    },

    close() {
      closeTask ??= queue.then(() => rendererStarted ? command('close') : undefined).catch(() => {});
      return closeTask;
    },
  };
}
