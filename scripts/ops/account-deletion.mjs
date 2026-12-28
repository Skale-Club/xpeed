import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { confirmDestructive, describeTarget, guardDestructive } from '../../db/guard-destructive.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_OBJECTS = 100_000;
const buckets = [
  'car-photos', 'session-photos', 'session-csv', 'trip-checkpoints', 'vehicle-fuel-records',
  'shared-trip-media', 'sim-laps', 'sim-tracks',
];

// Require review before permitting a new or changed direct account cascade.
const cascades = [
  'app_settings.user_id', 'car_profiles.user_id', 'chat_conversations.user_id', 'google_auth_identities.account_id',
  'maintenance_events.user_id', 'mcp_tokens.user_id', 'oauth_authorization_codes.user_id', 'oauth_refresh_tokens.user_id',
  'parameter_rules.user_id', 'session_deletions.user_id', 'session_flags.user_id', 'session_issue_jobs.user_id',
  'session_photos.user_id', 'session_rows.user_id', 'sessions.user_id', 'shared_reports.user_id',
  'sim_coach_goals.user_id', 'sim_devices.user_id', 'sim_friendships.user_a', 'sim_friendships.user_b',
  'sim_friendships.requested_by', 'sim_friendships.blocked_by', 'sim_handle_changes.user_id', 'sim_laps.user_id',
  'sim_link_requests.user_id', 'sim_pairing_codes.user_id', 'sim_personal_bests.user_id', 'sim_profiles.user_id',
  'sim_reports.reporter_id', 'sim_sessions.user_id', 'sim_shares.created_by', 'sim_tracks.user_id',
  'user_ai_preferences.user_id', 'user_preferences.user_id', 'user_quotas.user_id', 'vehicle_issues.user_id',
];
const detach = ['account_deletion_requests.account_id', 'sim_reports.decided_by', 'vehicle_issues.user_id'];
const linkedOwners = [
  ['sessions', 'car_profile_id', 'car_profiles'],
  ['maintenance_events', 'car_profile_id', 'car_profiles'],
  ['chat_conversations', 'car_profile_id', 'car_profiles'],
  ['vehicle_issues', 'car_profile_id', 'car_profiles'],
  ['session_deletions', 'car_profile_id', 'car_profiles'],
  ['session_issue_jobs', 'car_profile_id', 'car_profiles'],
  ['session_issue_jobs', 'session_id', 'sessions'],
  ['session_photos', 'session_id', 'sessions'],
  ['shared_reports', 'session_id', 'sessions'],
  ['chat_conversations', 'sim_session_id', 'sim_sessions'],
  ['sim_laps', 'session_id', 'sim_sessions'],
  ['sim_shares', 'session_id', 'sim_sessions', 'created_by'],
  ['sim_shares', 'lap_id', 'sim_laps', 'created_by'],
  ['sim_coach_goals', 'source_session_id', 'sim_sessions'],
  ['sim_session_setups', 'session_id', 'sim_sessions'],
  ['sim_personal_bests', 'lap_id', 'sim_laps'],
];
const fileReferences = [
  ['car_profiles', 'photo_path'], ['sessions', 'source_file_path'], ['session_photos', 'storage_path'],
  ['sim_laps', 'storage_path'], ['sim_tracks', 'storage_path'],
];

export const planHash = (plan) => createHash('sha256').update(JSON.stringify(plan)).digest('hex');
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0];
const count = async (db, table, condition, args) =>
  (await one(db, 'SELECT count(*)::int AS count FROM ' + table + ' WHERE ' + condition, args)).count;
const requireUuid = (value) => {
  if (!UUID.test(value ?? '')) throw new Error('An explicit lowercase UUID is required for each account and request.');
};

async function checkDatabase(db) {
  const { supported } = await one(db, "SELECT to_regclass('auth.identities') IS NULL "
    + "AND EXISTS (SELECT 1 FROM public.google_auth_projects) "
    + "AND NOT EXISTS (SELECT 1 FROM public.google_auth_projects WHERE allow_legacy) AS supported");
  if (!supported) throw new Error('Requires standalone Xpeed PostgreSQL with legacy sign-in disabled.');
}

async function checkOwnership(db, account) {
  for (const [table, link, parent, owner = 'user_id'] of linkedOwners) {
    const { conflict } = await one(db, 'SELECT EXISTS(SELECT 1 FROM public.' + table + ' AS c '
      + 'JOIN public.' + parent + ' AS p ON c.' + link + '=p.id WHERE '
      + '(p.user_id=$1 AND c.' + owner + ' IS NOT NULL AND c.' + owner + '<>$1) '
      + 'OR (c.' + owner + '=$1 AND p.user_id IS NOT NULL AND p.user_id<>$1)) AS conflict', [account]);
    if (conflict) throw new Error('Review cross-account ownership in ' + table + '.' + link);
  }
  for (const [table, path] of fileReferences) {
    const { conflict } = await one(db, 'SELECT EXISTS(SELECT 1 FROM public.' + table + ' WHERE split_part('
      + path + ", '/', 1)=$1 AND user_id::text IS DISTINCT FROM $1) "
      + "OR EXISTS(SELECT 1 FROM public." + table + " WHERE user_id::text=$1 AND " + path
      + "<> '' AND split_part(" + path + ", '/', 1)<>$1) AS conflict", [account]);
    if (conflict) throw new Error('Review an out-of-scope storage reference in ' + table + '.' + path);
  }
}

const reports = "((target_kind='profile' AND target_id=$1) OR "
  + "(target_kind='lap' AND target_id IN (SELECT id FROM public.sim_laps WHERE user_id=$1))) AND reporter_id<>$1";
const metadata = "bucket_id=ANY($2::text[]) AND split_part(name, '/', 1)=$1";

async function summarizeRows(db, account, legacy) {
  const { rows } = await db.query(
    "SELECT n.nspname AS schema, t.relname AS table, a.attname AS col, c.confdeltype AS action, cardinality(c.conkey) AS keys "
    + "FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace "
    + "JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1] "
    + "WHERE c.contype='f' AND c.confrelid='public.app_accounts'::regclass ORDER BY n.nspname,t.relname,a.attname",
  );
  const summary = {};
  for (const { schema, table, col, action, keys } of rows) {
    const field = table + '.' + col;
    if (schema !== 'public' || keys !== 1 || !(action === 'c' && cascades.includes(field) || action === 'n' && detach.includes(field))) {
      throw new Error('Review unexpected Xpeed account FK: ' + schema + '.' + field);
    }
    summary[field] = await count(db, 'public.' + table, col + '=$1', [account]);
  }
  for (const field of ['google_auth_identities.account_id', 'account_deletion_requests.account_id']) {
    if (!(field in summary)) throw new Error('Missing required account FK: ' + field);
  }
  summary.legacyIdentity = legacy ? await count(db, 'auth.users', 'id=$1', [legacy]) : 0;
  summary.securityEventsMinimized = await count(db, 'public.security_events', 'user_id=$1', [account]);
  summary.reportsMinimized = await count(db, 'public.sim_reports', reports, [account]);
  summary.storageMetadata = await count(db, 'storage.objects', metadata, [account, buckets]);
  return summary;
}

function assertObject(owner, bucket, path) {
  if (!buckets.includes(bucket) || !path.startsWith(owner + '/') || path.length > 512
    || path.split('/').some((part) => ['', '.', '..'].includes(part) || /[\\\x00-\x1f]/.test(part) || part.length > 200)) {
    throw new Error('Unsafe object in deletion storage scope.');
  }
}

async function listObjects(store, owner) {
  const objects = [];
  for (const bucket of buckets) {
    for await (const { path } of store.listAll(bucket, owner, { includeHidden: true })) {
      assertObject(owner, bucket, path);
      objects.push({ bucket, path });
      if (objects.length > MAX_OBJECTS) throw new Error('This account exceeds the object bound.');
    }
  }
  return objects;
}

async function getPlan(db, store, target, request, owner, lock) {
  const row = await one(db, 'SELECT account_id,storage_owner,storage_target_hash,status,requested_at FROM public.account_deletion_requests '
    + 'WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [request]);
  if (!row || !['pending', 'storage_pending'].includes(row.status) || owner !== (row.account_id ?? row.storage_owner)) {
    throw new Error('The request does not match this account or has already completed.');
  }
  const phase = row.status === 'pending' ? 'erase' : 'cleanup';
  if (phase === 'cleanup' && row.storage_target_hash !== planHash(target)) throw new Error('Cleanup must use the same database and storage target as erasure.');
  const account = await one(db, 'SELECT legacy_auth_id FROM public.app_accounts WHERE id=$1'
    + (lock && phase === 'erase' ? ' FOR UPDATE' : ''), [owner]);
  if ((phase === 'erase') !== Boolean(account)) throw new Error('Request and account state are inconsistent.');
  await checkOwnership(db, owner);
  const legacy = account?.legacy_auth_id ?? null;
  const summary = account ? await summarizeRows(db, owner, legacy) : {};
  const { rows: ledger } = await db.query('SELECT bucket,path FROM public.account_deletion_storage WHERE request_id=$1', [request]);
  for (const { bucket, path } of ledger) assertObject(owner, bucket, path);
  const current = await listObjects(store, owner);
  const combined = new Map([...ledger, ...current].map((object) => [object.bucket + '/' + object.path, object]));
  const objects = [...combined.keys()].sort().map((key) => combined.get(key));
  if (objects.length > MAX_OBJECTS) throw new Error('This account exceeds the object bound.');
  return { target, request, owner, phase, requested: new Date(row.requested_at).toISOString(), summary, objects, legacy };
}

async function transaction(db, work) {
  await db.query('BEGIN');
  try {
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query("SET LOCAL statement_timeout='60s'");
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function saveLedger(db, request, objects) {
  for (let offset = 0; offset < objects.length; offset += 500) {
    const batch = objects.slice(offset, offset + 500);
    await db.query('INSERT INTO public.account_deletion_storage(request_id,bucket,path) '
      + 'SELECT $1,bucket,path FROM unnest($2::text[],$3::text[]) AS fields(bucket,path) ON CONFLICT DO NOTHING',
    [request, batch.map(({ bucket }) => bucket), batch.map(({ path }) => path)]);
  }
}

async function eraseRows(db, { request, owner, objects, legacy, target }) {
  await saveLedger(db, request, objects);
  await db.query('INSERT INTO public.account_deletion_tombstones(identity_digest,request_id) '
    + 'SELECT public.account_deletion_identity_digest(issuer,tenant_id,subject),$2 '
    + 'FROM public.google_auth_identities WHERE account_id=$1', [owner, request]);
  await db.query("UPDATE public.security_events SET user_id=NULL,ip=NULL,detail='{}' WHERE user_id=$1", [owner]);
  await db.query('UPDATE public.sim_reports SET target_id=gen_random_uuid(),details=NULL WHERE ' + reports, [owner]);
  await db.query("DELETE FROM public.error_group_users WHERE user_hash=encode(sha256(convert_to('xpeed-errors:' || $1,'UTF8')),'hex')", [owner]);
  await db.query("DELETE FROM public.sim_rate WHERE key='account-delete:' || encode(sha256(convert_to($1,'UTF8')),'hex') "
    + "OR key IN (SELECT kind.prefix || d.id::text || kind.suffix FROM public.sim_devices d "
    + "CROSS JOIN (VALUES ('cerr:',''),('hb:',''),('lap:',''),('coach:',':GET'),('coach:',':POST')) AS kind(prefix,suffix) "
    + "WHERE d.user_id=$1::uuid)", [owner]);
  await db.query('DELETE FROM public.vehicle_issues WHERE user_id=$1', [owner]);
  await db.query('DELETE FROM storage.objects WHERE ' + metadata, [owner, buckets]);
  await db.query("UPDATE public.account_deletion_requests SET storage_owner=$2,storage_target_hash=$3,status='storage_pending',erased_at=now() WHERE id=$1", [request, owner, planHash(target)]);
  // The legacy row here is the inert copy in Xpeed's own database.
  if (legacy) await db.query('DELETE FROM auth.users WHERE id=$1', [legacy]);
  const gone = await one(db, 'DELETE FROM public.app_accounts WHERE id=$1 RETURNING id', [owner]);
  if (!gone) throw new Error('The verified Xpeed account was not erased.');
}

async function cleanup(db, store, { request, owner, objects }) {
  for (const bucket of buckets) {
    const paths = objects.filter((entry) => entry.bucket === bucket).map((entry) => entry.path);
    for (let offset = 0; offset < paths.length; offset += 100) await store.remove(bucket, paths.slice(offset, offset + 100));
  }
  if ((await listObjects(store, owner)).length) throw new Error('Files remain. Keep writers paused, re-plan and retry.');
  await transaction(db, async () => {
    await db.query('DELETE FROM public.account_deletion_storage WHERE request_id=$1', [request]);
    await db.query("UPDATE public.account_deletion_requests SET status='complete',storage_owner=NULL,storage_target_hash=NULL,completed_at=now() WHERE id=$1", [request]);
  });
}

export async function operate(db, store, { target, request, owner, command, hash, writersPaused }) {
  requireUuid(owner);
  requireUuid(request);
  await checkDatabase(db);
  if (command === 'plan') return transaction(db, async () => {
    await db.query('SET TRANSACTION READ ONLY');
    return getPlan(db, store, target, request, owner, false);
  });
  if (!writersPaused || !['erase', 'cleanup'].includes(command)) {
    throw new Error('Pause Xpeed writers before erasing an account or removing files.');
  }
  if (!/^[a-f0-9]{64}$/.test(hash ?? '')) throw new Error('Use the confirmation hash from the current plan.');
  const { locked } = await one(db, "SELECT pg_try_advisory_lock(hashtextextended('account-deletion:' || $1,0)) AS locked", [request]);
  if (!locked) throw new Error('Another operator is processing this request.');
  try {
    const plan = await transaction(db, async () => {
      const plan = await getPlan(db, store, target, request, owner, true);
      if (plan.phase !== command || planHash(plan) !== hash) throw new Error('Deletion plan changed. Review a fresh plan.');
      if (command === 'erase') await eraseRows(db, plan);
      else await saveLedger(db, request, plan.objects);
      return plan;
    });
    if (command === 'cleanup') await cleanup(db, store, plan);
    return plan;
  } finally {
    await db.query("SELECT pg_advisory_unlock(hashtextextended('account-deletion:' || $1,0))", [request]);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    request: { type: 'string' }, account: { type: 'string' }, confirm: { type: 'string' },
    'writers-paused': { type: 'boolean' }, 'verified-support': { type: 'boolean' },
    'i-know-this-is-production': { type: 'boolean' },
  } });
  const [command] = positionals;
  if (positionals.length !== 1 || !['list', 'queue-support', 'plan', 'erase', 'cleanup'].includes(command)) {
    throw new Error('Expected list, queue-support, plan, erase or cleanup.');
  }
  const url = process.env.DATABASE_URL;
  const database = describeTarget(url);
  if (!url || database.kind !== 'url') throw new Error('Set the explicit Xpeed DATABASE_URL.');
  const withStorage = ['plan', 'erase', 'cleanup'].includes(command);
  const driver = process.env.STORAGE_DRIVER || 'disk';
  if (withStorage && !['disk', 's3'].includes(driver)) throw new Error('Storage driver must be disk or s3.');
  const storageTarget = driver === 'disk' ? process.env.STORAGE_DIR : process.env.S3_ENDPOINT;
  let storageLabel = storageTarget && (driver === 'disk' ? resolve(storageTarget) : describeTarget(storageTarget).label + '/' + process.env.S3_BUCKET);
  if (withStorage && driver === 'disk' && storageLabel) {
    storageLabel = await realpath(storageLabel);
    if (!(await stat(storageLabel)).isDirectory()) throw new Error('Storage target must be Xpeed’s mounted data directory.');
  }
  if (withStorage && (!storageLabel || (driver === 's3' && !process.env.S3_BUCKET))) {
    throw new Error('Set the same explicit storage destination used by Xpeed.');
  }

  if (command !== 'list') requireUuid(values.account);
  if (withStorage) requireUuid(values.request);
  if (command === 'queue-support' && !values['verified-support']) throw new Error('Verify the requester first.');
  if (['erase', 'cleanup'].includes(command) && (!values['writers-paused'] || !/^[a-f0-9]{64}$/.test(values.confirm ?? ''))) {
    throw new Error('Pause writers and supply the current plan hash.');
  }
  if (['queue-support', 'erase', 'cleanup'].includes(command)) {
    const action = command + ' one verified Xpeed account';
    const guard = await guardDestructive({ targets: [url, storageTarget, storageLabel], action, argv });
    await confirmDestructive({ target: url, action, plan: ['Account ' + values.account, 'Request ' + (values.request ?? '(verified support)')],
      production: guard.production, argv });
  }

  const db = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
  await db.connect();
  try {
    await checkDatabase(db);
    if (command === 'list') {
      const result = await db.query("SELECT id,account_id,storage_owner,source,status,requested_at FROM public.account_deletion_requests "
        + "WHERE status IN ('pending','storage_pending') ORDER BY requested_at,id LIMIT 100");
      console.log(JSON.stringify(result.rows, null, 2));
      return;
    }
    if (command === 'queue-support') {
      const receipt = await one(db, "INSERT INTO public.account_deletion_requests(account_id,source) VALUES($1,'verified_support') "
        + 'ON CONFLICT (account_id) DO UPDATE SET account_id=EXCLUDED.account_id RETURNING id,status', [values.account]);
      console.log(JSON.stringify(receipt));
      return;
    }

    const { build } = await import('esbuild');
    const { outputFiles } = await build({
      entryPoints: [fileURLToPath(new URL('../../server/storage-driver.ts', import.meta.url))],
      write: false, bundle: true, platform: 'node', format: 'esm',
    });
    const { createStore } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
    const plan = await operate(db, createStore(), {
      target: [database.label + '/' + database.database, driver, storageLabel],
      request: values.request, owner: values.account, command, hash: values.confirm, writersPaused: values['writers-paused'],
    });
    const { objects, legacy, ...shown } = plan;
    const filesByBucket = Object.fromEntries(buckets.map((bucket) => [bucket, objects.filter((entry) => entry.bucket === bucket).length]));
    console.log(JSON.stringify({ ...shown, filesByBucket, confirmation: planHash(plan),
      state: { erase: 'storage_pending', cleanup: 'complete' }[command] ?? 'preview' }, null, 2));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    if (error.name === 'GuardError') console.error(error.message);
    else console.error(error.code ? 'Xpeed account deletion failed (' + error.code + '). Review the request and configuration.' : error.message);
    process.exitCode = 1;
  });
}
