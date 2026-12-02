import { createHash } from 'node:crypto';
import { gzipLap } from '../../src/lib/sim/lap-file.ts';
import { buildSyntheticLap, exampleCorners, scaleCorners } from '../../src/lib/sim/synthetic-lap.ts';
import { REVIEWER } from './play-reviewer-fixture.mjs';
import { requireReviewer } from './provision-play-reviewer.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const id = (label) => {
  const hash = sha256('xpeed-play-review-20261202/virtual/' + label);
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GAME = /^[a-z][a-z0-9_]{0,31}$/;
const SAFE_TEXT = /^[^\x00-\x1f\x7f-\x9f]{1,120}$/;
const RUNTIME = 'https://xpeed.skale.club';
const SESSION_KEY = 'synthetic-play-review-20261202';
const HANDLE = 'xpeed_review_demo';
const SYNTHETIC = 'synthetic Play review demo';
const TIMELINE = Date.parse('2026-12-01T18:15:00Z');
const CHANNELS = ['t', 'dist', 'speed', 'gear', 'throttle', 'brake', 'steer', 'g_long'];

function requireCatalog(catalog) {
  if (!catalog || !GAME.test(catalog.game) || !UUID.test(catalog.track?.id) || !UUID.test(catalog.car?.id) ||
      !SAFE_TEXT.test(catalog.track?.slug ?? '') || !SAFE_TEXT.test(catalog.track?.name ?? '') ||
      !SAFE_TEXT.test(catalog.car?.slug ?? '') || !SAFE_TEXT.test(catalog.car?.name ?? '')) {
    throw new Error('Provide explicit existing game, track and car catalog entries');
  }
  const lengthM = catalog.track.lengthM;
  if (!Number.isFinite(lengthM) || lengthM < 1500 || lengthM > 12_000) {
    throw new Error('Provide an existing track with a known catalog distance from 1500–12000 metres');
  }
  return {
    game: catalog.game,
    track: { id: catalog.track.id, slug: catalog.track.slug, name: catalog.track.name, lengthM },
    car: { id: catalog.car.id, slug: catalog.car.slug, name: catalog.car.name },
  };
}

/** Deterministic private telemetry and DB row plan, with no I/O or credentials. */
export async function makePlayReviewerVirtualFixture(selection) {
  const catalog = requireCatalog(selection);
  const accountId = REVIEWER.accountId;
  const sessionId = id('session');
  const catalogLinks = { game: catalog.game, track_id: catalog.track.id, car_id: catalog.car.id };
  const rows = [];
  const objects = [];
  let clock = TIMELINE;

  for (let index = 0; index < 2; index++) {
    const lapNumber = index + 1;
    const lengthM = catalog.track.lengthM;
    const shaped = scaleCorners(exampleCorners(), lengthM / 4200).map((corner, number) => number === 1 && index === 1
      ? { ...corner, minSpeedKmh: corner.minSpeedKmh + 5 } : corner);
    const { lap, truth } = buildSyntheticLap({
      lengthM, corners: shaped, hz: 10, channels: CHANNELS,
      game: catalog.game, trackName: catalog.track.slug, car: catalog.car.slug, lapNumber,
    });
    const { timeMs } = lap.header.lap;
    const first = Math.round(truth.timeAt(lengthM / 3) * 1000);
    const second = Math.round(truth.timeAt(lengthM * 2 / 3) * 1000) - first;
    const sectorsMs = [first, second, timeMs - first - second];
    const startedAt = new Date(clock).toISOString();
    clock += timeMs;
    lap.header = {
      ...lap.header,
      // Catalog identity is for private comparison only. The file carries no position/layout data.
      track: { name: catalog.track.slug },
      car: { name: catalog.car.slug },
      startedAt, lap: { ...lap.header.lap, sectorsMs },
      sessionId: SESSION_KEY, sessionKind: 'practice',
      recorder: { app: 'xpeed-review-fixture', version: '1.0.0', build: 'synthetic-review', source: 'review_fixture' },
    };
    const content = await gzipLap(lap);
    const identity = [catalog.game, catalog.track.slug, catalog.car.slug, startedAt, lapNumber, timeMs,
      lap.header.sampleCount].join('|');
    const rowId = id('lap-' + lapNumber);
    const storage_path = accountId + '/' + sha256(identity).slice(0, 40) + '.xlap.gz';
    objects.push({ path: storage_path, bucket: 'sim-laps', contentType: 'application/gzip',
      byteLength: content.byteLength, sha256: sha256(content), content });
    rows.push({
      id: rowId, user_id: accountId, device_id: null, session_id: sessionId, ...catalogLinks, identity,
      track_name: catalog.track.slug, car_name: catalog.car.slug, lap_number: lapNumber, time_ms: timeMs,
      valid: true, started_at: startedAt, created_at: startedAt, format_version: 2,
      sample_count: lap.header.sampleCount, size_bytes: content.byteLength, storage_path,
      sector_ms: sectorsMs, top_speed_kmh: Math.fround(Math.max(...lap.data.speed) * 3.6),
      plausible: false, plausibility: { reason: SYNTHETIC, plausible: false, failed: [] },
      recorder: lap.header.recorder, hidden: false, social_publication_allowed: false,
    });
    if (index === 0) clock += 3000;
  }

  const started_at = rows[0].started_at;
  const ended_at = new Date(clock).toISOString();
  const tables = {
    sim_profiles: [{ user_id: accountId, handle: HANDLE, display_name: 'Xpeed Synthetic Review Demo',
      visibility: 'private', handle_chosen: true, hidden: false, created_at: started_at, updated_at: started_at }],
    // The existing insert trigger computes lap_count, best_lap_ms and a private personal best.
    sim_sessions: [{ id: sessionId, user_id: accountId, ...catalogLinks, kind: 'practice',
      started_at, ended_at, lap_count: 0, best_lap_ms: null, origin: 'inferred',
      companion_session_id: null, created_at: started_at }],
    sim_laps: rows,
  };
  const result = {
    profileId: accountId, sessionId, lapIds: rows.map(({ id: lapId }) => lapId),
    lapCount: rows.length, bestLapId: rows.reduce((fast, lap) => lap.time_ms < fast.time_ms ? lap : fast).id,
    bestLapMs: Math.min(...rows.map(({ time_ms }) => time_ms)),
  };
  return { catalog, objects, tables, result };
}

async function hasRow(client, sql, values) {
  return (await client.query(sql, values)).rows.length > 0;
}

/** Inspects only. Apply and storage writes are deliberately absent from this tool. */
export async function inspectPlayReviewerVirtual(client, { catalog, accountId = REVIEWER.accountId,
  runtime = RUNTIME, mode = 'inspect', database, initialProfile } = {}) {
  if (mode !== 'inspect') throw new Error('This module only supports read-only inspection');
  if (accountId !== REVIEWER.accountId || runtime !== RUNTIME) throw new Error('Unexpected reviewer or runtime');
  if (typeof database !== 'string' || !database) throw new Error('Specify the expected database name');
  const fixture = await makePlayReviewerVirtualFixture(catalog);
  const { track, car, game } = fixture.catalog;
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await requireReviewer(client);
    const db = (await client.query(
      'SELECT current_database() AS name, (SELECT max(version) FROM public.xpeed_schema_migrations) AS revision',
    )).rows[0];
    if (db.name !== database || db.revision < '20261202111500') throw new Error('Unexpected database or missing Play migrations');
    if (!await hasRow(client,
      'SELECT 1 FROM public.sim_track_catalog WHERE id = $1 AND game = $2 AND slug = $3 AND name = $4 AND length_m = $5',
      [track.id, game, track.slug, track.name, track.lengthM],
    ) || !await hasRow(client,
      'SELECT 1 FROM public.sim_car_catalog WHERE id = $1 AND game = $2 AND slug = $3 AND name = $4',
      [car.id, game, car.slug, car.name],
    )) throw new Error('Catalog pins do not match existing rows');
    if (await hasRow(client, 'SELECT 1 WHERE public.has_play_terms($1)', [accountId])) {
      throw new Error('Reviewer has already enabled publication; stop before preparing private fixture');
    }

    let profilePlan = null;
    const profile = fixture.tables.sim_profiles[0];
    let profilePresent;
    if (initialProfile !== undefined) {
      const fields = Object.keys(profile);
      if (!initialProfile || Object.keys(initialProfile).length !== fields.length ||
          fields.some((field) => !Object.hasOwn(initialProfile, field)) ||
          initialProfile.user_id !== accountId || !/^driver_[a-z0-9]{6}$/.test(initialProfile.handle) ||
          initialProfile.display_name !== 'Driver ' + initialProfile.handle.slice(7, 11).toUpperCase() ||
          initialProfile.visibility !== 'public' || initialProfile.hidden !== false || initialProfile.handle_chosen !== false ||
          typeof initialProfile.created_at !== 'string' || initialProfile.created_at !== initialProfile.updated_at) {
        throw new Error('Initial profile pin must be the pristine generated reviewer profile');
      }
      const expected = Object.fromEntries(fields.map((field) => [field, initialProfile[field]]));
      const changes = { visibility: 'private', handle_chosen: true };
      const { rows } = await client.query(
        'SELECT profile IS NOT DISTINCT FROM jsonb_populate_record(NULL::public.sim_profiles, $2::jsonb) AS initial,' +
        ' profile IS NOT DISTINCT FROM jsonb_populate_record(profile, $3::jsonb) AS adopted' +
        ' FROM public.sim_profiles profile WHERE user_id = $1',
        [accountId, JSON.stringify(expected), JSON.stringify({ ...expected, ...changes, updated_at: undefined })],
      );
      if (rows.length !== 1 || (!rows[0].initial && !rows[0].adopted)) {
        throw new Error('Generated reviewer profile differs from the pinned snapshot');
      }
      profilePresent = rows[0].adopted;
      profilePlan = { expected, changes };
      fixture.tables.sim_profiles = [];
    } else {
      const { rows } = await client.query(
        'SELECT profile IS NOT DISTINCT FROM jsonb_populate_record(profile, $3::jsonb) AS exact' +
        ' FROM public.sim_profiles profile WHERE user_id = $1 OR handle = $2',
        [accountId, HANDLE, JSON.stringify(profile)],
      );
      if (rows.length > 1 || rows.some(({ exact }) => !exact)) {
        throw new Error('Reviewer profile or reserved handle conflicts with the fixture');
      }
      profilePresent = rows.length === 1;
    }

    const { sessionId, lapIds } = fixture.result;
    const objectPaths = fixture.objects.map(({ path }) => path);
    if (await hasRow(client, 'SELECT 1 FROM public.sim_sessions WHERE (user_id = $1 AND id <> $2) OR (id = $2 AND user_id <> $1) LIMIT 1', [accountId, sessionId])
      || await hasRow(client, 'SELECT 1 FROM public.sim_laps WHERE (user_id = $1 AND id <> ALL($2::uuid[]))' +
        ' OR ((id = ANY($2::uuid[]) OR storage_path = ANY($3::text[])) AND user_id <> $1) LIMIT 1',
        [accountId, lapIds, objectPaths])
      || await hasRow(client, 'SELECT 1 FROM public.sim_shares WHERE created_by = $1 LIMIT 1', [accountId])
      || await hasRow(client, 'SELECT 1 FROM public.sim_friendships WHERE user_a = $1 OR user_b = $1 LIMIT 1', [accountId])
      || await hasRow(client, 'SELECT 1 FROM public.sim_devices WHERE user_id = $1 LIMIT 1', [accountId])) {
      throw new Error('Reviewer already owns conflicting Virtual data or interactions');
    }

    const presentSession = await hasRow(client, 'SELECT 1 FROM public.sim_sessions WHERE id = $1', [fixture.result.sessionId]);
    const presentLaps = (await client.query('SELECT id FROM public.sim_laps WHERE id = ANY($1::uuid[])', [fixture.result.lapIds])).rows.length;
    const count = Number(profilePresent) + Number(presentSession) + presentLaps;
    if (count && count !== 4) throw new Error('Partial Virtual fixture requires operator review');
    if (count) {
      const stableSession = { ...fixture.tables.sim_sessions[0], lap_count: 2, best_lap_ms: fixture.result.bestLapMs };
      for (const [table, samples] of Object.entries({ sim_sessions: [stableSession], sim_laps: fixture.tables.sim_laps })) {
        const records = (await client.query(
          'SELECT persisted IS NOT DISTINCT FROM jsonb_populate_record(persisted, sample.value) AS match' +
          ' FROM jsonb_array_elements($1::jsonb) sample(value) JOIN public.' + table +
          " persisted ON persisted.id = (sample.value->>'id')::uuid",
          [JSON.stringify(samples)],
        )).rows;
        if (records.length !== samples.length || records.some(({ match }) => !match)) throw new Error('Stored Virtual fixture differs from the plan');
      }
    }
    const manifest = {
      version: 1, runtime, accountId, database: db.name, revision: db.revision,
      catalog: fixture.catalog, tables: fixture.tables, result: fixture.result, profilePlan,
      objects: fixture.objects.map(({ content, ...metadata }) => metadata),
    };
    await client.query('COMMIT');
    return { state: count ? 'present' : 'empty', manifest, planSha256: sha256(JSON.stringify(manifest)), objects: fixture.objects };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
