import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { PGlite } from '../../node_modules/.xpeed-audit-tools/node_modules/@electric-sql/pglite/dist/index.js';
import { migrate } from '../../db/migrate.mjs';
import { gunzipLap, packLap, unpackLap } from '../../src/lib/sim/lap-file.ts';
import { REVIEWER } from './play-reviewer-fixture.mjs';
import { inspectPlayReviewerVirtual, makePlayReviewerVirtualFixture } from './play-reviewer-virtual.mjs';

const catalog = {
  game: 'ac',
  track: { id: 'c214ebd8-f62d-4a9b-aca3-c1138437a6a0', slug: 'test-circuit', name: 'Disposable Test Circuit', lengthM: 4200 },
  car: { id: '38358ed8-eeec-4598-bf50-2aa7bdaf2d8c', slug: 'test-car', name: 'Disposable Test Car' },
};
const reviewer = REVIEWER.accountId;
let db;
let database;
let fixture;
const opts = () => ({ catalog, database });

before(async () => {
  db = await PGlite.create();
  await migrate({ query: async (sql, args) => args?.length ? db.query(sql, args) : (await db.exec(sql)).at(-1) });
  database = (await db.query('SELECT current_database() AS name')).rows[0].name;
  await db.query("INSERT INTO public.google_auth_projects (project_id) VALUES ('skaleclub')");
  await db.query('INSERT INTO public.app_accounts(id, phone, phone_verified) VALUES ($1, $2, true)', [reviewer, REVIEWER.phone]);
  await db.query('INSERT INTO public.google_auth_identities(issuer, subject, account_id) VALUES ($1, $2, $3)',
    [REVIEWER.issuer, REVIEWER.subject, reviewer]);
  const { track, car, game } = catalog;
  await db.query('INSERT INTO public.sim_track_catalog(id, game, slug, name, length_m) VALUES ($1,$2,$3,$4,$5)',
    [track.id, game, track.slug, track.name, track.lengthM]);
  await db.query('INSERT INTO public.sim_car_catalog(id, game, slug, name) VALUES ($1,$2,$3,$4)',
    [car.id, game, car.slug, car.name]);
  fixture = await makePlayReviewerVirtualFixture(catalog);
});
after(async () => db?.close());

test('creates two distinct, repeatable v2 XLAP files with no coordinates or layout claim', async () => {
  const replay = await makePlayReviewerVirtualFixture(catalog);
  assert.deepEqual(replay, fixture);
  assert.notEqual(fixture.tables.sim_laps[0].time_ms, fixture.tables.sim_laps[1].time_ms);
  for (const [index, object] of fixture.objects.entries()) {
    const row = fixture.tables.sim_laps[index];
    assert.equal(object.path, row.storage_path);
    assert.match(object.path, new RegExp('^' + reviewer + '/[a-f0-9]{40}\\.xlap\\.gz$'));
    assert.equal(object.byteLength, row.size_bytes);
    assert.equal(createHash('sha256').update(object.content).digest('hex'), object.sha256);
    const lap = await gunzipLap(object.content);
    assert.equal(lap.version, 2);
    assert.equal(lap.header.lap.timeMs, row.time_ms);
    assert.equal(lap.header.lap.number, index + 1);
    assert.equal(lap.header.sessionKind, 'practice');
    assert.equal(lap.header.recorder.app, 'xpeed-review-fixture');
    assert.equal(lap.header.lap.sectorsMs.reduce((sum, value) => sum + value, 0), row.time_ms);
    assert.equal(lap.header.track.lengthM, undefined);
    assert.deepEqual(Object.keys(lap.data), ['t', 'dist', 'speed', 'gear', 'throttle', 'brake', 'steer', 'g_long']);
    assert.equal(unpackLap(packLap(lap)).header.sampleCount, row.sample_count);
    assert.ok(row.sample_count > 350);
  }
});

test('supports read-only inspection, stable hashes and a private profile', async () => {
  const first = await inspectPlayReviewerVirtual(db, opts());
  const again = await inspectPlayReviewerVirtual(db, opts());
  assert.equal(first.state, 'empty');
  assert.equal(first.planSha256, again.planSha256);
  assert.equal(first.manifest.tables.sim_profiles[0].visibility, 'private');
  assert.equal(first.manifest.tables.sim_profiles[0].handle_chosen, true);
  assert.deepEqual(first.manifest.tables.sim_laps.map((row) => [
    row.plausible, row.plausibility.reason, row.social_publication_allowed, row.device_id,
  ]), Array.from({ length: 2 }, () => [false, 'synthetic Play review demo', false, null]));
  assert.deepEqual((await db.query('SELECT id FROM public.sim_laps')).rows, []);
});

test('refuses wrong account, runtime, database, catalogue and apply mode', async () => {
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), accountId: catalog.track.id }), /Unexpected reviewer/);
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), runtime: 'https://example.invalid' }), /Unexpected reviewer/);
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), database: 'wrong' }), /Unexpected database/);
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), mode: 'apply' }), /read-only/);
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), catalog: {
    ...catalog, track: { ...catalog.track, slug: 'different-circuit' },
  } }), /Catalog pins/);
});

test('refuses wrong provider identity and enabled publication', async () => {
  await db.query("UPDATE public.google_auth_identities SET subject='wrong' WHERE account_id=$1", [reviewer]);
  await assert.rejects(inspectPlayReviewerVirtual(db, opts()), /expected Google identity/);
  await db.query('UPDATE public.google_auth_identities SET subject=$1 WHERE account_id=$2', [REVIEWER.subject, reviewer]);
  await db.query("INSERT INTO public.play_terms_acceptances(user_id, version) VALUES ($1,'2026-12-02')", [reviewer]);
  await assert.rejects(inspectPlayReviewerVirtual(db, opts()), /already enabled publication/);
  await db.query('DELETE FROM public.play_terms_acceptances WHERE user_id=$1', [reviewer]);
});

test('adopts a pristine generated profile without consent and recognizes an exact complete replay', async () => {
  // Simulate a profile created before the private-by-default release guard.
  await db.query("INSERT INTO public.play_terms_acceptances(user_id,version) VALUES ($1,'2026-12-02')", [reviewer]);
  await db.query("INSERT INTO public.sim_profiles(user_id,handle,display_name,created_at,updated_at) VALUES ($1,'driver_ab12cd','Driver AB12',$2,$2)",
    [reviewer, '2026-12-02T05:43:02.927316+00:00']);
  await db.query('DELETE FROM public.play_terms_acceptances WHERE user_id=$1', [reviewer]);
  const initialProfile = (await db.query('SELECT to_jsonb(p) AS profile FROM public.sim_profiles p')).rows[0].profile;
  await assert.rejects(inspectPlayReviewerVirtual(db, opts()), /reserved handle conflicts/);
  const shift = '2026-12-02T05:43:02.927317+00:00';
  await assert.rejects(inspectPlayReviewerVirtual(db, { ...opts(), initialProfile: { ...initialProfile, created_at: shift, updated_at: shift } }), /differs from the pinned snapshot/);
  const pinned = { ...opts(), initialProfile };
  const plan = await inspectPlayReviewerVirtual(db, pinned);
  assert.equal(plan.state, 'empty');
  assert.deepEqual(plan.manifest.profilePlan, { expected: initialProfile, changes: { visibility: 'private', handle_chosen: true } });
  assert.deepEqual(plan.manifest.tables.sim_profiles, []);
  await db.query("UPDATE public.sim_profiles SET visibility='private', handle_chosen=true, updated_at=now() WHERE user_id=$1", [reviewer]);
  const changed = (await db.query('SELECT to_jsonb(p) AS profile FROM public.sim_profiles p')).rows[0].profile;
  assert.deepEqual({ ...changed, updated_at: initialProfile.updated_at }, { ...initialProfile, ...plan.manifest.profilePlan.changes });
  assert.equal((await db.query('SELECT public.has_play_terms($1) AS accepted', [reviewer])).rows[0].accepted, false);
  for (const [table, rows] of Object.entries(plan.manifest.tables)) {
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]).join(', ');
    await db.query('INSERT INTO public.' + table + ' (' + cols + ') SELECT ' + cols +
      ' FROM jsonb_populate_recordset(NULL::public.' + table + ', $1::jsonb)', [JSON.stringify(rows)]);
  }

  assert.deepEqual((await db.query('SELECT lap_count,best_lap_ms FROM public.sim_sessions WHERE user_id=$1', [reviewer])).rows,
    [{ lap_count: 2, best_lap_ms: fixture.result.bestLapMs }]);
  assert.deepEqual((await db.query('SELECT lap_id,best_ms FROM public.sim_personal_bests WHERE user_id=$1', [reviewer])).rows,
    [{ lap_id: fixture.result.bestLapId, best_ms: fixture.result.bestLapMs }]);
  assert.deepEqual((await db.query('SELECT id FROM public.sim_laps WHERE user_id=$1 AND (plausible OR social_publication_allowed)', [reviewer])).rows, []);
  const api = await db.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE authenticated');
    await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      iss: REVIEWER.issuer, sub: REVIEWER.subject, aud: 'skaleclub', firebase: { sign_in_provider: 'phone' },
    })]);
    return (await tx.query('SELECT public.sim_v1_session($1) AS result', [fixture.result.sessionId])).rows[0].result;
  });
  assert.equal(api.session.bestLapMs, fixture.result.bestLapMs);
  assert.deepEqual(api.laps.map(({ id }) => id), fixture.result.lapIds);
  const { rows: ranking } = await db.query("SELECT public.sim_leaderboard_catalog(NULL, 'track', $1, $2) AS items",
    [catalog.game, catalog.track.id]);
  assert.deepEqual(ranking, [{ items: [] }]);

  const replay = await inspectPlayReviewerVirtual(db, pinned);
  assert.equal(replay.state, 'present');
  assert.equal(replay.planSha256, plan.planSha256);
  await db.query('UPDATE public.sim_laps SET plausible=true WHERE id=$1', [fixture.result.lapIds[0]]);
  await assert.rejects(inspectPlayReviewerVirtual(db, pinned), /differs from the plan/);
});
