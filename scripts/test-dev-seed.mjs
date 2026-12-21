// The made-up development data (scripts/lib/dev-seed-data.mjs): same rows every time, nobody real, every status covered.
import assert from 'node:assert/strict';
import test from 'node:test';
import { friendships, lapPlans, people, realRows, seedId } from './lib/dev-seed-data.mjs';

const values = (rows, key) => new Set(rows.map((row) => row[key]));

test('the same rows come out every time, each with its own id', () => {
  const first = realRows();
  assert.deepEqual(realRows(), first);
  assert.deepEqual(lapPlans('ana', 0.5), lapPlans('ana', 0.5));
  const ids = [...people, ...friendships, ...Object.values(first).flat()].map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(seedId('a'), seedId('b'));
});

test('nobody real: reserved addresses and numbers only', () => {
  for (const { email, phone } of people) {
    assert.ok(email || phone);
    if (email) assert.match(email, /@example\.test$/);
    if (phone) assert.match(phone, /^\+1202555010\d$/);
  }
  assert.ok(realRows().car_profiles.every(({ vin, is_admin }) => vin === null && is_admin === false));
});

test('every problem status and severity, every service and every friendship state', () => {
  const rows = realRows();
  assert.deepEqual([...values(rows.vehicle_issues, 'status')].sort(), ['active', 'ignored', 'recurred', 'resolved']);
  assert.deepEqual([...values(rows.vehicle_issues, 'severity')].sort(), ['critical', 'easy_fix', 'serious', 'warning']);
  assert.deepEqual([...values(rows.session_flags, 'severity')].sort(), ['attention', 'critical', 'normal']);
  assert.equal(values(rows.maintenance_events, 'event_type').size, 18);
  assert.deepEqual([...values(friendships, 'status')].sort(), ['accepted', 'blocked', 'pending']);
  assert.ok(friendships.every(({ user_a, user_b }) => user_a < user_b));
});

test('every child row belongs to a parent of the same person', () => {
  const rows = realRows(), owner = new Map([...rows.car_profiles, ...rows.sessions].map((row) => [row.id, row.user_id]));
  const own = new Set(people.map(({ id }) => id));
  for (const row of [...rows.sessions, ...rows.vehicle_issues, ...rows.maintenance_events, ...rows.chat_conversations]) {
    assert.ok(own.has(row.user_id));
    assert.equal(owner.get(row.car_profile_id), row.user_id);
  }
  assert.ok([...rows.session_rows, ...rows.session_flags, ...rows.vehicle_issue_occurrences].every(({ session_id }) => owner.has(session_id)));
  assert.ok(rows.car_profiles.some(({ id }) => !rows.sessions.some(({ car_profile_id }) => car_profile_id === id)), 'one car has no trips');
});

test('together the drivers cover every kind of session, void laps, rain and laps without weather', () => {
  const laps = people.flatMap(({ key }) => lapPlans(key).map((plan) => ({ ...plan, driver: key })));
  assert.deepEqual([...values(laps, 'sessionKind')].sort(), ['practice', 'qualifying', 'race']);
  assert.ok(laps.some(({ valid }) => !valid) && laps.some(({ weather }) => weather === 'rain') && laps.some(({ weather }) => !weather));
  assert.equal(new Set(laps.map(({ driver, startedAt, track, number }) => `${driver}${track.name}${startedAt}${number}`)).size, laps.length);
});
