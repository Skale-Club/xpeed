import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createThumbnails } from './thumbnails.mjs';
import { revision } from './workspace.mjs';

const origin = 'http://127.0.0.1:5200';
const item = { id: 'dashboard', kind: 'screen', name: 'Dashboard' };
const other = { id: 'estimate', kind: 'screen', name: 'Estimate' };
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function fixture(t, runCommand = render, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xpeed-thumbnails-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.match(path.basename(directory), /^xpeed-thumbnails-/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, cache: createThumbnails(directory, origin, { runCommand, ...options }) };
}

async function render(command, file) {
  if (command === 'eval') return { result: true };
  if (command === 'screenshot') fs.writeFileSync(file, 'fixture capture');
}

test('screen and component captures use the isolated preview entry point', async t => {
  const calls = [];
  const { cache } = fixture(t, async (...args) => {
    calls.push(args);
    return render(...args);
  });
  await cache.get({ ...item, scenario: 'dashboard & overview', route: '/app/dashboard' }, 1440, 'a');
  await cache.get({ id: 'badge', kind: 'component', name: 'Status+Badge' }, 768, 'a');
  assert.deepEqual(calls.filter(([command]) => command === 'open'), [
    ['open', origin + '/ui-explorer/preview.html?scenario=dashboard+%26+overview'],
    ['open', origin + '/ui-explorer/preview.html?name=Status%2BBadge'],
  ]);
  assert.deepEqual(calls.filter(([command]) => command === 'set'), [
    ['set', 'viewport', '1440', '900'],
    ['set', 'viewport', '768', '1024'],
  ]);
});

test('fallback manifests from an earlier capture policy are ignored', async t => {
  const { directory, cache } = fixture(t);
  const legacyKey = revision(JSON.stringify(['xtimator-isolated-v1', item, 390, 'a'])) + '.png';
  const legacyManifest = 'latest-' + revision(JSON.stringify(['xtimator-isolated-v1', item.kind, item.id, 390])) + '.json';
  fs.writeFileSync(path.join(directory, legacyKey), 'legacy capture');
  fs.writeFileSync(path.join(directory, legacyManifest), JSON.stringify({ file: legacyKey }));
  assert.equal(cache.state(item, 390, 'a').file, null);
  assert.notEqual(path.basename(await cache.get(item, 390, 'a')), legacyKey);
  assert.equal(fs.readFileSync(path.join(directory, legacyKey), 'utf8'), 'legacy capture');
});

test('fallback captures persist across source changes and cache instances, isolated by width', async t => {
  const { directory, cache } = fixture(t);
  const first = await cache.get(item, 390, 'a');
  assert.deepEqual(cache.state(item, 390, 'a'), { file: first, fresh: true, status: 'ready' });
  assert.deepEqual(cache.state(item, 390, 'b'), {
    file: first, fresh: false, status: 'idle', position: undefined,
  });
  assert.equal(cache.state(item, 768, 'b').file, null);
  const reopened = createThumbnails(directory, origin, { runCommand: render });
  assert.equal(reopened.state(item, 390, 'b').file, first);

  fs.utimesSync(first, new Date(0), new Date(0));
  const next = await reopened.get(item, 390, 'b');
  assert.notEqual(next, first);
  assert.equal(reopened.state(item, 390, 'a').file, first);
  assert.equal(reopened.state(item, 390, 'c').file, next);
});

test('fallback manifests only accept cache screenshot basenames', async t => {
  const { directory, cache } = fixture(t);
  const first = await cache.get(item, 390, 'a');
  const [manifest] = fs.readdirSync(directory).filter(name => name.startsWith('latest-'));
  for (const invalid of [first, '../' + path.basename(first), './' + path.basename(first), 'outside.png']) {
    fs.writeFileSync(path.join(directory, manifest), JSON.stringify({ file: invalid }));
    assert.equal(cache.state(item, 390, 'b').file, null);
  }
});

test('duplicate requests share one capture and separate items render sequentially', async t => {
  const gate = deferred();
  const calls = [];
  const { cache } = fixture(t, async (...args) => {
    calls.push(args);
    if (args[0] === 'open' && args[1].endsWith('scenario=dashboard')) await gate.promise;
    return render(...args);
  });
  const first = cache.get(item, 390, 'a');
  const duplicate = cache.get(item, 390, 'a');
  const second = cache.get(other, 390, 'a');
  await tick();
  assert.equal(cache.state(item, 390, 'a').status, 'rendering');
  assert.equal(cache.state(other, 390, 'a').status, 'queued');
  assert.equal(cache.state(other, 390, 'a').position, 2);
  assert.equal(calls.filter(([command]) => command === 'open').length, 1);
  gate.resolve();
  const [firstPath, duplicatePath] = await Promise.all([first, duplicate, second]);
  assert.equal(firstPath, duplicatePath);
  assert.equal(calls.filter(([command]) => command === 'screenshot').length, 2);
});

test('a failed screenshot stays unpublished, preserves the earlier capture, and retries after the cooldown', async t => {
  let time = 1;
  let dashboardOpens = 0;
  let activeUrl;
  let fail = false;
  const { directory, cache } = fixture(t, async (...args) => {
    const [command, argument] = args;
    if (command === 'open') {
      activeUrl = argument;
      if (argument.endsWith('scenario=dashboard')) dashboardOpens++;
    }
    if (command === 'screenshot' && fail && activeUrl.endsWith('scenario=dashboard')) {
      fs.writeFileSync(argument, 'partial capture');
      throw Error('renderer failed while writing');
    }
    return render(...args);
  }, { now: () => time });
  const previous = await cache.get(item, 390, 'a');
  fail = true;
  const result = await Promise.allSettled([cache.get(item, 390, 'b'), cache.get(other, 390, 'b')]);
  assert.deepEqual(result.map(entry => entry.status), ['rejected', 'fulfilled']);
  assert.equal(cache.state(item, 390, 'b').file, previous);
  assert.equal(cache.state(item, 390, 'b').status, 'failed');
  assert.equal(fs.readdirSync(directory).filter(name => name.endsWith('.png')).length, 2);
  await assert.rejects(cache.get(item, 390, 'b'), /Reload later/);
  assert.equal(dashboardOpens, 2);

  time += 60_000;
  fail = false;
  assert.equal(cache.state(item, 390, 'b').status, 'idle');
  assert.notEqual(await cache.get(item, 390, 'b'), previous);
  assert.equal(dashboardOpens, 3);
});

test('capture waits for mount and fonts, and rejects explicit errors and timeouts', async t => {
  let elapsed = 0;
  let mode = 'ready';
  let screenshots = 0;
  const { cache } = fixture(t, async (...args) => {
    if (args[0] === 'screenshot') screenshots++;
    if (args[0] !== 'eval') return render(...args);
    elapsed = 0;
    const window = { __UI_EXPLORER_READY__: false };
    const fonts = { status: 'loading' };
    if (mode === 'error') window.__UI_EXPLORER_ERROR__ = 'fixture mount failed';
    const result = await vm.runInNewContext(args[1], {
      window,
      document: { fonts },
      performance: { now: () => elapsed },
      setTimeout(resolve, delay) {
        elapsed += delay;
        if (mode === 'ready' && elapsed >= 100) window.__UI_EXPLORER_READY__ = true;
        if (mode === 'ready' && elapsed >= 300) fonts.status = 'loaded';
        resolve();
      },
    });
    return { result };
  });
  await cache.get(item, 390, 'a');
  assert.equal(elapsed, 300);
  mode = 'error';
  await assert.rejects(cache.get(item, 390, 'b'), /fixture mount failed/);
  assert.equal(elapsed, 0);
  mode = 'timeout';
  await assert.rejects(cache.get(item, 390, 'c'), /within 12 seconds/);
  assert.equal(elapsed, 12_000);
  assert.equal(screenshots, 1);
});

test('closing waits for the active capture and keeps queued jobs from reopening the renderer', async t => {
  const gate = deferred();
  const calls = [];
  const { cache } = fixture(t, async (...args) => {
    calls.push(args);
    if (args[0] === 'open') await gate.promise;
    return render(...args);
  });
  const active = cache.get(item, 390, 'a');
  const queued = cache.get(other, 390, 'a');
  await tick();
  const closed = cache.close();
  gate.resolve();
  await Promise.all([active, assert.rejects(queued, /closing/), closed, cache.close()]);
  assert.deepEqual(calls.map(([command]) => command), ['set', 'open', 'eval', 'screenshot', 'close']);
});
