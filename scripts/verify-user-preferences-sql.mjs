// Isolated PostgreSQL contract for public.user_preferences (the display choices on the account):
// no server, app database, provider or credentials. The browser reaches the table through /api/db as
// the `authenticated` role, so this checks what row level security lets a person do with it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(pathToFileURL(resolve(process.env.XPEED_TEST_TOOLS_ROOT ?? 'node_modules/.xpeed-audit-tools', 'package.json')));
const { PGlite } = require('@electric-sql/pglite');
const db = await PGlite.create();
const id = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const user = id(1), other = id(2), gone = id(3);
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; if (process.env.VERBOSE) console.log(name); };
const asUser = async (who, fn, role = 'authenticated') => {
  await db.exec(`BEGIN; SET LOCAL ROLE ${role}`);
  try {
    await db.query("SELECT set_config('test.user_id',$1,true)", [who ?? '']);
    const result = await fn(); await db.exec('COMMIT'); return result;
  } catch (error) { await db.exec('ROLLBACK'); throw error; }
};
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
// The statement server/db-query.ts builds for upsert({ ... }, { onConflict: 'user_id' }).
const upsert = (values, ignore = false) => {
  const keys = Object.keys(values);
  const list = keys.map((k) => `"${k}"`).join(', ');
  const updates = keys.filter((k) => k !== 'user_id');
  const conflict = ignore || updates.length === 0 ? 'DO NOTHING' : `DO UPDATE SET ${updates.map((k) => `"${k}" = EXCLUDED."${k}"`).join(', ')}`;
  return rows(`INSERT INTO public.user_preferences AS t (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::public.user_preferences, $1::jsonb)
    ON CONFLICT ("user_id") ${conflict} RETURNING to_jsonb(t) AS r`, [JSON.stringify([values])]);
};
try {
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO authenticated,anon,service_role;
    CREATE FUNCTION public.current_app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('test.user_id',true),'')::uuid $$;
    CREATE TABLE app_accounts(id uuid PRIMARY KEY);
    -- Like db/compat.sql: new tables would otherwise be open to every API role.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;`);
  await db.query('INSERT INTO app_accounts VALUES($1),($2),($3)', [user, other, gone]);
  const sql = readFileSync(new URL('../supabase/migrations/20261228120000_user_preferences.sql', import.meta.url), 'utf8');
  await check('migration is repeatable', async () => { await db.exec(sql); await db.exec(sql); });

  await check('a person creates their own row, choices left out stay NULL (not chosen yet)', async () => {
    const [{ r }] = await asUser(user, () => upsert({ user_id: user, currency: 'EUR', modes: ['real'] }));
    assert.equal(r.currency, 'EUR'); assert.deepEqual(r.modes, ['real']);
    assert.equal(r.distance_unit, null); assert.equal(r.language, null); assert.equal(r.advanced_tools, null);
    assert.ok(r.updated_at);
  });

  await check('the seed does not overwrite a row that already exists', async () => {
    const result = await asUser(user, () => upsert({ user_id: user, currency: 'USD', language: 'en' }, true));
    assert.equal(result.length, 0);
    assert.equal((await rows('SELECT currency FROM user_preferences WHERE user_id=$1', [user]))[0].currency, 'EUR');
  });

  await check('a change updates only its own columns and moves updated_at forward, whatever the client sends', async () => {
    const before = (await rows('SELECT updated_at FROM user_preferences WHERE user_id=$1', [user]))[0].updated_at;
    const [{ r }] = await asUser(user, () => upsert({ user_id: user, language: 'pt-BR', updated_at: '2000-01-01T00:00:00Z' }));
    assert.equal(r.language, 'pt-BR'); assert.equal(r.currency, 'EUR');
    assert.ok(new Date(r.updated_at) >= new Date(before), 'updated_at went backwards');
    assert.ok(new Date(r.updated_at).getUTCFullYear() > 2000, 'the client set updated_at');
    await asUser(user, () => rows("UPDATE user_preferences SET timezone='America/Sao_Paulo', updated_at='1999-01-01' WHERE user_id=$1", [user]));
    assert.ok((await rows('SELECT updated_at FROM user_preferences WHERE user_id=$1', [user]))[0].updated_at.getUTCFullYear() > 2000);
  });

  await check('a person sees and changes only their own row', async () => {
    await asUser(other, () => upsert({ user_id: other, distance_unit: 'mi' }));
    assert.deepEqual((await asUser(user, () => rows('SELECT user_id FROM user_preferences'))).map((r) => r.user_id), [user]);
    assert.equal((await asUser(user, () => rows("UPDATE user_preferences SET distance_unit='km' WHERE user_id=$1 RETURNING 1", [other]))).length, 0);
    assert.equal((await rows('SELECT distance_unit FROM user_preferences WHERE user_id=$1', [other]))[0].distance_unit, 'mi');
    await assert.rejects(asUser(user, () => upsert({ user_id: gone, currency: 'BRL' })), /row-level security/);
    await assert.rejects(asUser(user, () => rows('UPDATE user_preferences SET user_id=$1 WHERE user_id=$2', [gone, user])), /row-level security/);
    // Upserting someone else's existing row: the conflict update is refused, never applied.
    await assert.rejects(asUser(user, () => upsert({ user_id: other, distance_unit: 'km' })), /row-level security/);
    assert.equal((await rows('SELECT distance_unit FROM user_preferences WHERE user_id=$1', [other]))[0].distance_unit, 'mi');
  });

  await check('nobody signed in, and no browser delete', async () => {
    assert.equal((await asUser(null, () => rows('SELECT * FROM user_preferences'))).length, 0);
    await assert.rejects(asUser(null, () => rows('SELECT * FROM user_preferences'), 'anon'), /permission denied/);
    await assert.rejects(asUser(user, () => rows('DELETE FROM user_preferences WHERE user_id=$1', [user])), /permission denied/);
  });

  await check('values the app does not know are refused', async () => {
    for (const bad of [
      { distance_unit: 'yards' }, { volume_unit: 'gal' }, { consumption_unit: 'mpg' }, { currency: 'JPY' }, { temperature_unit: 'K' },
      { language: 'fr' }, { language: 'pt' }, { timezone: '' }, { timezone: 'x'.repeat(65) },
      { modes: [] }, { modes: ['real', 'other'] },
    ]) await assert.rejects(asUser(user, () => upsert({ user_id: user, ...bad })), /check constraint/, JSON.stringify(bad));
    const [{ r }] = await asUser(user, () => upsert({ user_id: user, distance_unit: 'mi', volume_unit: 'US gal', consumption_unit: 'L/100km',
      currency: 'BRL', temperature_unit: 'F', timezone: 'UTC', language: 'es-ES', advanced_tools: true, modes: ['real', 'virtual'] }));
    assert.equal(r.volume_unit, 'US gal'); assert.deepEqual(r.modes, ['real', 'virtual']); assert.equal(r.advanced_tools, true);
  });

  await check('the server (service role) reads and writes any row', async () => {
    await db.exec('BEGIN; SET LOCAL ROLE service_role');
    await db.query("UPDATE user_preferences SET currency='USD' WHERE user_id=$1", [other]);
    assert.equal((await rows('SELECT count(*)::int AS n FROM user_preferences')).at(0).n, 2);
    await db.exec('COMMIT');
  });

  await check('the row goes with the account', async () => {
    await db.query('DELETE FROM app_accounts WHERE id=$1', [user]);
    assert.equal((await rows('SELECT count(*)::int AS n FROM user_preferences WHERE user_id=$1', [user]))[0].n, 0);
    assert.equal((await rows('SELECT count(*)::int AS n FROM user_preferences WHERE user_id=$1', [other]))[0].n, 1);
  });
  console.log(JSON.stringify({ suite: 'user-preferences-sql', passed }));
} finally {
  await db.close();
}
