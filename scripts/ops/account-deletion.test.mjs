import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ensureIdentityProject, migrate } from '../../db/migrate.mjs';
import { operate, planHash } from './account-deletion.mjs';

const { PGlite } = await import(pathToFileURL(resolve('node_modules/.xpeed-audit-tools/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db = await PGlite.create();
const dir = await mkdtemp(join(tmpdir(), 'xpeed-account-delete-'));
const { outputFiles } = await build({
  entryPoints: ['server/files.ts'], write: false, bundle: true, platform: 'node', format: 'esm',
});
const { DiskStore } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const store = new DiskStore(dir);
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const issuer = 'https://securetoken.google.com/fake-delete-test';
const subject = 'fake-account';
const claims = (sub) => ({ sub, iss: issuer, aud: 'fake-delete-test', firebase: { sign_in_provider: 'google.com' } });
async function asIdentified(sub, sql, args, role = 'authenticated') {
  await db.exec('BEGIN; SET LOCAL ROLE ' + role);
  try {
    await db.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims(sub))]);
    const result = await db.query(sql, args);
    await db.exec('COMMIT');
    return result.rows[0]?.result;
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}
const submit = (sub, confirmation) =>
  asIdentified(sub, 'SELECT public.request_account_deletion($1) AS result', [confirmation]);
const add = async (bucket, account, file) =>
  store.put(bucket, account + '/' + file, Uint8Array.of(1), { upsert: false });
const confirmation = 'delete-xpeed-account';

try {
  await migrate({ query: async (sql, args) => args ? db.query(sql, args) : (await db.exec(sql)).at(-1) });
  await ensureIdentityProject(db, 'fake-delete-test');
  await db.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [owner, 'legacy@example.test']);
  await db.query('INSERT INTO public.app_accounts(id,legacy_auth_id) VALUES ($1,$1),($2,NULL)', [owner, other]);
  await db.query("INSERT INTO public.google_auth_identities VALUES ($1,'',$2,$3),($1,'','second-method',$3),($1,'','other',$4)", [issuer, subject, owner, other]);
  const car = await asIdentified(subject, "INSERT INTO public.car_profiles(name) VALUES ('Car A') RETURNING id AS result");
  await asIdentified('other', "INSERT INTO public.car_profiles(name) VALUES ('Car B')");
  const trip = await asIdentified(subject, "INSERT INTO public.sessions(user_id,car_profile_id,source_filename,source_file_path) VALUES ($1,$2,'trip.csv',$3) RETURNING id AS result",
    [owner, car, owner + '/trip/own.csv']);
  await db.query('INSERT INTO public.session_rows(session_id,data) VALUES ($1,$2)', [trip, '{"speed":23}']);
  await asIdentified(subject, 'INSERT INTO public.shared_reports(session_id,user_id) VALUES ($1,$2)', [trip, owner]);
  await db.query("INSERT INTO public.sim_devices(user_id,name,token_hash) VALUES ($1,'A device',$2),($3,'B device',$4)",
    [owner, 'a'.repeat(64), other, 'b'.repeat(64)]);
  await db.query("INSERT INTO public.security_events(user_id,event_type,ip) VALUES ($1,'fake','127.0.0.1'),($2,'other','127.0.0.2')", [owner, other]);
  await db.query("INSERT INTO public.sim_reports(reporter_id,target_kind,target_id,reason,details) VALUES ($1,'profile',$2,'other','private')", [other, owner]);
  assert.equal(await submit(subject, 'other'), null);
  assert.equal(await submit('not-registered', confirmation), null);
  await assert.rejects(asIdentified(subject, 'SELECT * FROM public.account_deletion_requests', [], 'authenticated'), /permission denied/);
  await assert.rejects(asIdentified(subject, 'SELECT public.request_account_deletion($1)', [confirmation], 'anon'), /permission denied/);
  const request = (await submit(subject, confirmation)).id;
  assert.equal((await submit('second-method', confirmation)).id, request);
  assert.equal((await submit(subject, confirmation)).id, request);
  assert.equal((await submit(subject, confirmation)).id, request);
  assert.equal((await submit(subject, confirmation)).id, request);
  assert.ok((await submit(subject, confirmation)).wait > 0);
  assert.notEqual((await submit('other', confirmation)).id, request);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.app_accounts')).rows[0].n, 2);

  await add('car-photos', owner, '.private.png');
  await add('session-csv', owner, 'trip/own.csv');
  await add('car-photos', other, 'keep.png');
  const args = { target: 'isolated-test', request, owner };
  await assert.rejects(operate(db, store, { ...args, owner: other, command: 'plan' }), /does not match/);
  const first = await operate(db, store, { ...args, command: 'plan' });
  assert.equal(first.phase, 'erase');
  assert.equal(first.objects.length, 2);
  assert.ok(first.objects.some(({ path }) => path.endsWith('.private.png')));
  await assert.rejects(operate(db, store, { ...args, command: 'erase', hash: planHash(first) }), /Pause/);
  await add('sim-laps', owner, 'another');
  await assert.rejects(operate(db, store, { ...args, command: 'erase', hash: planHash(first), writersPaused: true }), /plan changed/);
  const plan = await operate(db, store, { ...args, command: 'plan' });
  await operate(db, store, { ...args, command: 'erase', hash: planHash(plan), writersPaused: true });
  assert.deepEqual((await db.query('SELECT id FROM public.app_accounts')).rows, [{ id: other }]);
  assert.deepEqual((await db.query('SELECT user_id FROM public.car_profiles')).rows, [{ user_id: other }]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM auth.users')).rows[0].n, 0);
  for (const table of ['sessions', 'session_rows', 'shared_reports', 'session_deletions']) {
    assert.equal((await db.query('SELECT count(*)::int AS n FROM public.' + table)).rows[0].n, 0);
  }
  assert.deepEqual((await db.query('SELECT user_id FROM public.sim_devices')).rows, [{ user_id: other }]);
  assert.equal((await db.query('SELECT status FROM public.account_deletion_requests WHERE id=$1', [request])).rows[0].status, 'storage_pending');
  assert.equal((await db.query("SELECT user_id,ip FROM public.security_events WHERE event_type='fake'")).rows[0].user_id, null);
  const preserved = (await db.query('SELECT reporter_id,target_id,details FROM public.sim_reports')).rows[0];
  assert.equal(preserved.reporter_id, other);
  assert.notEqual(preserved.target_id, owner);
  assert.equal(preserved.details, null);
  for (const sub of [subject, 'second-method']) {
    await assert.rejects(asIdentified(sub, 'SELECT public.register_google_user() AS result'), /Xpeed sign-in unavailable/);
    assert.equal(await asIdentified(sub, 'SELECT public.current_app_user_id() AS result'), null);
  }

  await assert.rejects(operate(db, store, { ...args, target: 'different-storage-target', command: 'plan' }), /same database and storage target/);
  const clean = await operate(db, store, { ...args, command: 'plan' });
  let chops = 0;
  const flakyStore = {
    listAll: store.listAll.bind(store),
    remove: async (...options) => {
      if (++chops === 2) throw new Error('simulated storage outage');
      await store.remove(...options);
    },
  };
  await assert.rejects(operate(db, flakyStore, { ...args, command: 'cleanup', hash: planHash(clean), writersPaused: true }), /simulated storage outage/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.account_deletion_storage WHERE request_id=$1', [request])).rows[0].n, 3);
  assert.equal((await db.query('SELECT status FROM public.account_deletion_requests WHERE id=$1', [request])).rows[0].status, 'storage_pending');
  await operate(db, store, { ...args, command: 'cleanup', hash: planHash(clean), writersPaused: true });
  assert.ok(await store.head('car-photos', other + '/keep.png'));
  assert.equal(await store.head('car-photos', owner + '/.private.png'), null);
  assert.deepEqual((await db.query('SELECT status,account_id,storage_owner FROM public.account_deletion_requests WHERE id=$1', [request])).rows,
    [{ status: 'complete', account_id: null, storage_owner: null }]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.account_deletion_storage')).rows[0].n, 0);
  console.log('PASS deletion queue, account isolation, tombstone, transactional erasure and retryable storage cleanup');
} catch (error) {
  console.error(error.message, error.code ?? "", error.query?.slice(0, 150) ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
  await rm(dir, { recursive: true, force: true });
}
