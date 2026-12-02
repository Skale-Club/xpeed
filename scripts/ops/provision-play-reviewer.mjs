// This module opens no connections. Pass a dedicated, idle PostgreSQL client from
// the operator's reviewed connection flow. Only an explicit apply can write.
import { makeReviewerFixture, REVIEWER } from './play-reviewer-fixture.mjs';

const quoted = (name) => '"' + name.replaceAll('"', '""') + '"';
const tableName = (table) => 'public.' + quoted(table);

export async function requireReviewer(client, apply = false) {
  const lock = apply ? ' FOR UPDATE' : '';
  const account = await client.query(
    'SELECT id FROM public.app_accounts WHERE id = $1 AND email IS NULL' +
    ' AND phone = $2 AND phone_verified IS TRUE AND legacy_auth_id IS NULL' + lock,
    [REVIEWER.accountId, REVIEWER.phone],
  );
  if (account.rows.length !== 1) throw new Error('Reviewer account does not match the pinned verified phone identity');
  const identity = await client.query(
    'SELECT issuer, tenant_id, subject FROM public.google_auth_identities WHERE account_id = $1' + lock,
    [REVIEWER.accountId],
  );
  if (identity.rows.length !== 1 || identity.rows[0].issuer !== REVIEWER.issuer ||
      identity.rows[0].subject !== REVIEWER.subject || identity.rows[0].tenant_id !== '') {
    throw new Error('Reviewer account does not have the expected Google identity');
  }
  const project = await client.query(
    "SELECT project_id FROM public.google_auth_projects WHERE project_id = $1 AND tenant_id = ''" + lock,
    ['skaleclub'],
  );
  if (project.rows.length !== 1) throw new Error('Reviewer Google project is not registered');
}

async function requireOwnedRowsOnly(client, fixture) {
  const scopes = {
    app_accounts: [REVIEWER.accountId],
    car_profiles: fixture.car_profiles.map(({ id }) => id),
    sessions: fixture.sessions.map(({ id }) => id),
    vehicle_issues: fixture.vehicle_issues.map(({ id }) => id),
  };
  // Discover schema-declared ownership and references to the seeded parent IDs,
  // including relations introduced by later migrations.
  const { rows: foreignKeys } = await client.query(
    "SELECT parent.relname AS parent, child.relname AS child, col.attname AS column" +
    " FROM pg_constraint fk JOIN pg_class parent ON parent.oid = fk.confrelid" +
    " JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace" +
    " JOIN pg_class child ON child.oid = fk.conrelid" +
    " JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace" +
    " JOIN pg_attribute col ON col.attrelid = child.oid AND col.attnum = fk.conkey[1]" +
    " JOIN pg_attribute ref ON ref.attrelid = parent.oid AND ref.attnum = fk.confkey[1]" +
    " WHERE fk.contype = 'f' AND parent_ns.nspname = 'public' AND child_ns.nspname = 'public'" +
    " AND array_length(fk.conkey, 1) = 1 AND ref.attname = 'id' AND parent.relname = ANY($1::text[])" +
    ' ORDER BY parent.relname, child.relname, col.attname',
    [Object.keys(scopes)],
  );
  for (const { parent, child, column } of foreignKeys) {
    if (child === 'google_auth_identities') continue; // Checked exactly above.
    const allowed = fixture[child]?.map(({ id }) => id) ?? [];
    const { rows } = await client.query(
      'SELECT 1 FROM ' + tableName(child) + ' WHERE ' + quoted(column) + ' = ANY($1::uuid[])' +
      (allowed.length ? ' AND id <> ALL($2::uuid[])' : '') + ' LIMIT 1',
      allowed.length ? [scopes[parent], allowed] : [scopes[parent]],
    );
    if (rows.length) throw new Error('Reviewer has data outside the fixture in ' + child);
  }
}

async function inspectFixture(client, fixture, apply) {
  const receipt = {};
  for (const [table, entries] of Object.entries(fixture)) {
    const qualified = tableName(table);
    const { rows } = await client.query(
      'SELECT existing.id, existing IS NOT DISTINCT FROM jsonb_populate_record(existing, sample.value) AS exact' +
      ' FROM jsonb_array_elements($1::jsonb) AS sample(value)' +
      " JOIN " + qualified + " existing ON existing.id = (sample.value->>'id')::uuid" +
      (apply ? ' FOR UPDATE OF existing' : ''),
      [JSON.stringify(entries)],
    );
    if (rows.some(({ exact }) => !exact)) throw new Error('Existing row conflicts with the fixture in ' + table);
    const existingIds = new Set(rows.map(({ id }) => id));
    receipt[table] = {
      existing: entries.filter(({ id }) => existingIds.has(id)).map(({ id }) => id),
      missing: entries.filter(({ id }) => !existingIds.has(id)).map(({ id }) => id),
    };
  }
  return receipt;
}

async function insertMissing(client, fixture, receipt) {
  // Existing ownership triggers resolve the Google identity inside the transaction.
  // The pinned database account and identity have already been locked and checked.
  const claims = { iss: REVIEWER.issuer, sub: REVIEWER.subject, aud: 'skaleclub', firebase: { sign_in_provider: 'phone' } };
  await client.query(
    "SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
    [JSON.stringify(claims), REVIEWER.subject],
  );
  const identity = await client.query('SELECT public.current_app_user_id() AS id');
  if (identity.rows[0]?.id !== REVIEWER.accountId) throw new Error('Ownership triggers cannot resolve the reviewer identity');
  for (const [table, entries] of Object.entries(fixture)) {
    const missing = new Set(receipt[table].missing);
    if (!missing.size) continue;
    const qualified = tableName(table);
    const cols = Object.keys(entries[0]).map(quoted);
    await client.query(
      'INSERT INTO ' + qualified + ' (' + cols.join(', ') + ')' +
      ' SELECT ' + cols.map((col) => 'entry.' + col).join(', ') +
      ' FROM jsonb_populate_recordset(NULL::' + qualified + ', $1::jsonb) AS entry',
      [JSON.stringify(entries.filter(({ id }) => missing.has(id)))],
    );
  }
}

/**
 * Opens and closes its own transaction on a dedicated client. The default
 * transaction is read-only. Changes and conflicts are rejected on every run.
 */
export async function provisionPlayReviewer(client, { mode = 'inspect', accountId = REVIEWER.accountId } = {}) {
  if (accountId !== REVIEWER.accountId) throw new Error('Unexpected reviewer account ID');
  if (!['inspect', 'apply'].includes(mode)) throw new Error('Use inspect or apply mode');
  const apply = mode === 'apply';
  const fixture = makeReviewerFixture();
  await client.query(apply ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await requireReviewer(client, apply);
    await requireOwnedRowsOnly(client, fixture);
    const plan = await inspectFixture(client, fixture, apply);
    if (apply) {
      await insertMissing(client, fixture, plan);
      const after = await inspectFixture(client, fixture, false);
      if (Object.values(after).some(({ missing }) => missing.length)) throw new Error('Reviewer fixture did not verify');
    }
    await client.query('COMMIT');
    return {
      mode, accountId,
      tables: Object.fromEntries(Object.entries(plan).map(([table, entry]) => [table, {
        existingCount: entry.existing.length,
        [apply ? 'insertedCount' : 'plannedCount']: entry.missing.length,
        ids: fixture[table].map(({ id }) => id),
      }])),
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
