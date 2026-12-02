import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '../../node_modules/.xpeed-audit-tools/node_modules/@electric-sql/pglite/dist/index.js';
import { migrate } from '../../db/migrate.mjs';
import { makeReviewerFixture, REVIEWER, reviewerFuelObjects } from './play-reviewer-fixture.mjs';
import { provisionPlayReviewer } from './provision-play-reviewer.mjs';

const other = 'f4329fc2-126c-4006-afe9-573b8a31f49a';
const accountId = REVIEWER.accountId;
const carId = makeReviewerFixture().car_profiles[0].id;
let db;

async function addCar(id, owner, subject) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      iss: REVIEWER.issuer, sub: subject, aud: 'skaleclub', firebase: { sign_in_provider: 'phone' },
    })]);
    await tx.query("INSERT INTO public.car_profiles (id, user_id, name) VALUES ($1, $2, 'Existing car')", [id, owner]);
  });
}

before(async () => {
  db = await PGlite.create();
  const migrationClient = {
    query: async (sql, args) => args?.length ? db.query(sql, args) : (await db.exec(sql)).at(-1),
  };
  await migrate(migrationClient);
  await db.query('INSERT INTO public.google_auth_projects (project_id) VALUES ($1)', ['skaleclub']);
  await db.query('INSERT INTO public.app_accounts (id, phone, phone_verified) VALUES ($1, $2, true)', [accountId, REVIEWER.phone]);
  await db.query('INSERT INTO public.app_accounts (id) VALUES ($1)', [other]);
  await db.query('INSERT INTO public.google_auth_identities (issuer, subject, account_id) VALUES ($1, $2, $3)',
    [REVIEWER.issuer, REVIEWER.subject, accountId]);
  await db.query('INSERT INTO public.google_auth_identities (issuer, subject, account_id) VALUES ($1, $2, $3)',
    [REVIEWER.issuer, 'other-test-subject', other]);
});
after(async () => db?.close());

test('rejects a different account ID and an unsupported mode before opening a transaction', async () => {
  await assert.rejects(provisionPlayReviewer(null, { accountId: other }), /Unexpected reviewer account ID/);
  await assert.rejects(provisionPlayReviewer(null, { mode: 'force' }), /Use inspect or apply mode/);
});

test('defaults to a read-only inspection and verifies the pinned identity', async () => {
  const preview = await provisionPlayReviewer(db);
  assert.equal(preview.mode, 'inspect');
  assert.equal(preview.tables.sessions.plannedCount, 3);
  assert.equal(preview.tables.session_rows.plannedCount, 180);
  assert.deepEqual((await db.query('SELECT id FROM public.car_profiles')).rows, []);

  await db.query("UPDATE public.google_auth_identities SET subject = 'wrong-subject' WHERE account_id = $1", [accountId]);
  await assert.rejects(provisionPlayReviewer(db, { mode: 'apply' }), /expected Google identity/);
  await db.query('UPDATE public.google_auth_identities SET subject = $1 WHERE account_id = $2', [REVIEWER.subject, accountId]);
});

test('refuses a conflicting fixture ID and any nonfixture reviewer-owned data', async () => {
  const unrelated = 'eeef23cf-44bf-432d-8a6c-7f7a5acbe724';
  await addCar(unrelated, accountId, REVIEWER.subject);
  await assert.rejects(provisionPlayReviewer(db, { mode: 'apply' }), /data outside the fixture in car_profiles/);
  await db.query('DELETE FROM public.car_profiles WHERE id = $1', [unrelated]);

  await addCar(carId, other, 'other-test-subject');
  await assert.rejects(provisionPlayReviewer(db, { mode: 'apply' }), /row conflicts with the fixture in car_profiles/);
  assert.deepEqual((await db.query('SELECT user_id FROM public.car_profiles WHERE id = $1', [carId])).rows, [{ user_id: other }]);
  await db.query('DELETE FROM public.car_profiles WHERE id = $1', [carId]);
});

test('rolls back earlier fixture writes when a later insert fails', async () => {
  const client = {
    query(sql, params) {
      if (sql.startsWith('INSERT INTO public."session_rows"')) throw new Error('intentional write failure');
      return db.query(sql, params);
    },
  };
  await assert.rejects(provisionPlayReviewer(client, { mode: 'apply' }), /intentional write failure/);
  assert.deepEqual((await db.query('SELECT id FROM public.car_profiles')).rows, []);
  assert.deepEqual((await db.query('SELECT id FROM public.sessions')).rows, []);
});

test('applies only the pinned synthetic records, then reports zero writes on repeat', async () => {
  const result = await provisionPlayReviewer(db, { mode: 'apply' });
  const counts = Object.values(result.tables).map(({ insertedCount }) => insertedCount);
  assert.deepEqual(counts, [1, 3, 180, 1, 2, 2, 1]);
  assert.deepEqual((await db.query('SELECT user_id, vin, is_admin FROM public.car_profiles')).rows,
    [{ user_id: accountId, vin: null, is_admin: false }]);
  assert.deepEqual((await db.query('SELECT row_count, created_at = session_start AS timestamps_match FROM public.sessions')).rows,
    Array.from({ length: 3 }, () => ({ row_count: 60, timestamps_match: true })));
  const replay = await provisionPlayReviewer(db, { mode: 'apply' });
  assert.ok(Object.values(replay.tables).every(({ insertedCount }) => insertedCount === 0));
  assert.deepEqual(replay.tables.sessions.ids, result.tables.sessions.ids);
});

test('returns deterministic private fuel objects consistent with the app storage format', () => {
  const objects = reviewerFuelObjects();
  assert.deepEqual(objects, reviewerFuelObjects());
  assert.equal(objects.length, 2);
  for (const { bucket, path, contentType, data } of objects) {
    assert.equal(bucket, 'vehicle-fuel-records');
    assert.equal(path, [accountId, carId, data.id + '.json'].join('/'));
    assert.equal(contentType, 'application/json');
    assert.equal(data.totalPaid / data.litres, data.pricePerLitre);
    assert.equal(data.source, 'receipt');
  }
});
