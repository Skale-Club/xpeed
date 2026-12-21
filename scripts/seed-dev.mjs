// Fills the DEVELOPMENT database with made-up people, cars, trips, problems, services and Virtual laps.
//   npm run db:seed:dev              says what it would do (the inserts run and are rolled back)
//   npm run db:seed:dev -- --apply   does it
// Only adds rows with its own fixed ids: nothing that is already there is changed or removed, and a second run adds nothing.
// Laps go through the app's own upload handler (api/sim/laps.ts), so sessions, catalogs and personal bests are the real ones.
// Lap files live in STORAGE_DIR (.dev-files), which is per computer: run it once more on another computer to write the files there.
import 'dotenv/config';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import pg from 'pg';
import { assertSafeTarget } from '../db/sync.mjs';
import { ANCHOR, friendships, handleOf, ISSUER, lapPlans, people, realRows, seedId } from './lib/dev-seed-data.mjs';
import { edgeFunctions } from './esbuild-edge.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const apply = process.argv.includes('--apply');
const say = (message) => console.log(`[seed-dev] ${message}`);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const iso = (time) => new Date(time).toISOString();
const DAY = 86_400_000;
const TERMS = '2026-12-02';

async function insert(client, table, rows, conflict = 'id') {
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]).map((name) => `"${name}"`).join(', ');
  const result = await client.query(
    `INSERT INTO public.${table} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::public.${table}, $1::jsonb) ON CONFLICT (${conflict}) DO NOTHING`,
    [JSON.stringify(rows)],
  );
  return result.rowCount;
}

/** People, the Real side, public profiles and friends: one transaction, kept only with --apply. */
async function seedRows(client) {
  const added = {};
  const add = async (table, rows, conflict) => { added[table] = (added[table] ?? 0) + await insert(client, table, rows, conflict); };
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL statement_timeout = '60s'");
    await add('app_accounts', people.map(({ id, name, email, phone }) => ({ id, email, phone, email_verified: Boolean(email), phone_verified: Boolean(phone), full_name: name, created_at: iso(ANCHOR - 210 * DAY) })));
    await add('google_auth_identities', people.map(({ id, subject }) => ({ issuer: ISSUER, tenant_id: '', subject, account_id: id })), 'issuer, tenant_id, subject');
    const rows = realRows();
    for (const person of people) {
      // The tables' own triggers write the owner from the signed-in identity.
      const claims = { iss: ISSUER, sub: person.subject, aud: 'skaleclub', firebase: { sign_in_provider: 'phone' } };
      await client.query("SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)", [JSON.stringify(claims), person.subject]);
      const who = (await client.query('SELECT public.current_app_user_id() AS id')).rows[0].id;
      if (who !== person.id) throw new Error(`The database does not recognize the made-up identity of ${person.key}`);
      const mine = Object.fromEntries(Object.entries(rows).filter(([, list]) => list.length && 'user_id' in list[0]).map(([table, list]) => [table, list.filter((row) => row.user_id === person.id)]));
      const trips = new Set(mine.sessions.map(({ id }) => id)), issues = new Set(mine.vehicle_issues.map(({ id }) => id)), chats = new Set(mine.chat_conversations.map(({ id }) => id));
      for (const table of Object.keys(rows)) {
        await add(table, mine[table] ?? rows[table].filter((row) => (row.issue_id ? issues.has(row.issue_id) : row.conversation_id ? chats.has(row.conversation_id) : trips.has(row.session_id))));
      }
    }
    const social = people.filter(({ visibility }) => visibility);
    await add('play_terms_acceptances', social.map(({ id }) => ({ user_id: id, version: TERMS, accepted_at: iso(ANCHOR - 30 * DAY) })), 'user_id, version');
    await add('sim_profiles', social.map((person) => ({ user_id: person.id, handle: handleOf(person), display_name: person.name.slice(0, 40), visibility: person.visibility, handle_chosen: true })), 'user_id');
    await add('sim_friendships', friendships);
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  return added;
}

async function loadApp(temp) {
  await build({
    stdin: {
      resolveDir: root, loader: 'ts',
      contents: `export { default as laps } from './api/sim/laps.ts'; export { gzipLap } from './src/lib/sim/lap-file.ts'; export { closePool } from './server/db.ts';
        export { buildSyntheticLap, exampleCorners, scaleCorners } from './src/lib/sim/synthetic-lap.ts';`,
    },
    outfile: resolve(temp, 'app.mjs'), bundle: true, platform: 'node', format: 'esm', external: ['pg', 'jose', '@supabase/supabase-js'],
    tsconfig: resolve(root, 'tsconfig.app.json'), absWorkingDir: root, logLevel: 'error', plugins: [edgeFunctions],
  });
  return import(pathToFileURL(resolve(temp, 'app.mjs')).href);
}

/** One made-up lap file: the project's synthetic lap, with the driver's skill in the hairpin, the last corner and the throttle. */
async function lapBytes(app, plan) {
  const corners = app.scaleCorners(app.exampleCorners(), plan.track.lengthM / 4200).map((corner, index) => (
    index === 1 ? { ...corner, brakeDist: corner.brakeDist + plan.skill * 8, minSpeedKmh: corner.minSpeedKmh + plan.skill * 3 }
      : index === 5 ? { ...corner, minSpeedKmh: corner.minSpeedKmh + plan.skill * 5 } : corner));
  const pits = plan.outLap || plan.inLap ? 1.12 : 1;
  const { lap, truth } = app.buildSyntheticLap({
    lengthM: plan.track.lengthM, corners, hz: 10, noise: 0.5, seed: plan.seed, accel: 0.08 + plan.skill * 0.004,
    trackName: plan.track.name, car: plan.car.name, game: plan.track.game, lapNumber: plan.number, valid: plan.valid,
  });
  const timeMs = Math.round(lap.header.lap.timeMs * pits), third = plan.track.lengthM / 3;
  const first = Math.round(truth.timeAt(third) * 1000 * pits), second = Math.round(truth.timeAt(third * 2) * 1000 * pits) - first;
  return app.gzipLap({
    ...lap,
    header: {
      ...lap.header, track: plan.track.title ? { name: plan.track.name, title: plan.track.title, lengthM: plan.track.lengthM } : { name: plan.track.name, lengthM: plan.track.lengthM }, car: plan.car,
      lap: { number: plan.number, timeMs, valid: plan.valid, sectorsMs: [first, second, timeMs - first - second], outLap: plan.outLap, inLap: plan.inLap },
      startedAt: plan.startedAt, sampleRateHz: lap.header.sampleRateHz / pits, sessionId: plan.sessionId, sessionKind: plan.sessionKind,
      ...(plan.weather ? { weather: plan.weather, airTempC: plan.airTempC, trackTempC: plan.trackTempC } : {}),
      ...(plan.tyreCompound ? { tyreCompound: plan.tyreCompound } : {}), ...(plan.aids ? { aids: plan.aids } : {}),
    },
    data: { ...lap.data, t: Float32Array.from(lap.data.t, (value) => value * pits), ...(lap.data.speed ? { speed: Float32Array.from(lap.data.speed, (value) => value / pits) } : {}) },
  });
}

async function seedLaps(pool, app) {
  let sent = 0, known = 0, files = 0;
  // One driver's laps go in order; the drivers go side by side, on few connections: the development pooler takes 15 in all.
  const results = await Promise.allSettled(people.filter(({ visibility }) => visibility).map(async (driver, index) => {
    const id = seedId(`device/${driver.key}`), key = `xpd_${randomBytes(24).toString('hex')}`;
    // The key exists only while this runs: it is replaced by the hash of nothing known at the end.
    await pool.query(
      `INSERT INTO public.sim_devices (id, user_id, name, token_hash, companion_version, last_state) VALUES ($1, $2, $3, $4, '1.0.0-demo', 'idle')
       ON CONFLICT (id) DO UPDATE SET token_hash = EXCLUDED.token_hash`, [id, driver.id, `Demo rig ${driver.key}`, sha(key)]);
    try {
      for (const plan of lapPlans(driver.key, 0.6 - index * 0.2)) {
        const bytes = await lapBytes(app, plan);
        const response = await app.laps(new Request('http://localhost/api/sim/laps', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/gzip' }, body: bytes }));
        const body = await response.json();
        if (!response.ok) throw new Error(`Lap refused (${response.status}): ${JSON.stringify(body)}`);
        if (!body.duplicate) { sent++; continue; }
        known++;
        const { storage_path } = (await pool.query('SELECT storage_path FROM public.sim_laps WHERE id = $1 AND user_id = $2', [body.id, driver.id])).rows[0];
        const file = resolve(process.env.STORAGE_DIR, 'sim-laps', storage_path);
        if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, bytes); files++; }
      }
    } finally { await pool.query('UPDATE public.sim_devices SET token_hash = $2 WHERE id = $1', [id, sha(randomBytes(32))]); }
  }));
  const failure = results.find(({ status }) => status === 'rejected');
  if (failure) throw failure.reason;
  return { sent, known, files };
}

/** Goals, setups, a shared link and a report, on the sessions the laps created. */
async function seedStudy(client) {
  const added = {};
  await client.query('BEGIN');
  try {
    for (const key of ['ana', 'carla']) {
      const user_id = people.find((person) => person.key === key).id;
      const sessions = (await client.query('SELECT id, game, track_id, car_id, best_lap_ms FROM public.sim_sessions WHERE user_id = $1 ORDER BY started_at, id', [user_id])).rows;
      const goals = ['active', 'completed', 'archived'].map((status, index) => {
        const session = sessions[index], metric = ['best_lap_ms', 'consistency_ms', 'valid_lap_pct'][index];
        return { id: seedId(`goal/${key}/${status}`), user_id, source_session_id: session.id, game: session.game, track_id: session.track_id, car_id: session.car_id,
          title: ['Take half a second off the best lap', 'Keep the laps within 0.4 s', 'Finish 90% clean laps'][index], notes: 'Made-up goal.', metric, target: [Math.max(1000, (session.best_lap_ms ?? 90_000) - 500), 400, 90][index], status };
      });
      added.sim_coach_goals = (added.sim_coach_goals ?? 0) + await insert(client, 'sim_coach_goals', goals);
      const [session] = sessions, base = seedId(`setup/${key}/1`);
      const setups = [['Base setup', '6', null], ['Less rear wing', '4', base]].map(([label, wing, parent_id], index) => ({
        id: seedId(`setup/${key}/${index + 1}`), user_id, game: session.game, track_id: session.track_id, car_id: session.car_id, parent_id, label, notes: 'Made-up setup.',
        parameters: [{ name: 'Rear wing', value: wing, unit: 'clicks' }, { name: 'Front tyre pressure', value: '27.4', unit: 'psi' }, { name: 'Brake bias', value: '56.2', unit: '%' }],
      }));
      for (const setup of setups) added.sim_setup_versions = (added.sim_setup_versions ?? 0) + await insert(client, 'sim_setup_versions', [setup]);
      added.sim_session_setups = (added.sim_session_setups ?? 0) + await insert(client, 'sim_session_setups', [{ session_id: session.id, user_id, version_id: base }], 'session_id');
      added.sim_shares = (added.sim_shares ?? 0) + await insert(client, 'sim_shares', [{ id: seedId(`share/${key}`), token_hash: sha(randomBytes(32)), session_id: session.id, created_by: user_id }]);
    }
    const [reporter, target] = ['ana', 'grace'].map((key) => people.find((person) => person.key === key).id);
    added.sim_reports = await insert(client, 'sim_reports', [{ id: seedId('report/1'), reporter_id: reporter, target_kind: 'profile', target_id: target, reason: 'other', details: 'Made-up report for the moderation screen.' }]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  return added;
}

const url = process.env.DATABASE_URL;
assertSafeTarget(url, process.env.PROD_DATABASE_URL);
const supabase = /supabase\.(co|com)/.test(url);
if (supabase) process.env.DATABASE_SSL = 'true';
Object.assign(process.env, { DATA_BACKEND: 'own', DATABASE_POOL_SIZE: '5', STORAGE_DIR: process.env.STORAGE_DIR || resolve(root, '.dev-files'), STORAGE_SECRET: process.env.STORAGE_SECRET || 'dev-seed', FIREBASE_PROJECT_ID: 'skaleclub' });
const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
mkdirSync(resolve(root, 'node_modules/.cache'), { recursive: true });
const temp = mkdtempSync(resolve(root, 'node_modules/.cache/xpeed-seed-'));
let app;
try {
  await client.connect();
  const rows = await seedRows(client);
  say(`${apply ? 'added' : 'would add'}: ${Object.entries(rows).map(([table, count]) => `${table} ${count}`).join(', ')}`);
  app = await loadApp(temp);
  if (!apply) {
    let laps = 0, bytes = 0;
    for (const { key, visibility } of people) if (visibility) for (const plan of lapPlans(key)) { bytes += (await lapBytes(app, plan)).length; laps++; }
    say(`would send ${laps} laps (${(bytes / 1e6).toFixed(1)} MB). Nothing was changed; run again with --apply.`);
  } else {
    const pool = new pg.Pool({ connectionString: url, max: 2, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
    const laps = await seedLaps(pool, app).finally(() => pool.end());
    say(`laps: ${laps.sent} sent, ${laps.known} already there, ${laps.files} files written on this computer`);
    say(`added: ${Object.entries(await seedStudy(client)).map(([table, count]) => `${table} ${count}`).join(', ')}`);
  }
} catch (error) {
  console.error(`[seed-dev] FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await app?.closePool();
  await client.end().catch(() => {});
  rmSync(temp, { recursive: true, force: true });
}
