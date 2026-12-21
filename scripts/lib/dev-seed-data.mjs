// Made-up people, cars, trips and laps for the development database (npm run db:seed:dev).
// Pure and deterministic: the same call gives the same rows, so a second run adds nothing.
import { createHash } from 'node:crypto';

export const SEED = 'xpeed-dev-seed-v1';
export const ISSUER = 'https://securetoken.google.com/skaleclub';
/** Every date is counted back from here. */
export const ANCHOR = Date.parse('2026-12-21T12:00:00Z');
const HOUR = 3_600_000, DAY = 24 * HOUR;

export function seedId(label) {
  const hash = createHash('sha256').update(`${SEED}/${label}`).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), `8${hash.slice(13, 16)}`, `a${hash.slice(17, 20)}`, hash.slice(20, 32)].join('-');
}

export function randomFrom(label) {
  let state = createHash('sha256').update(`${SEED}/${label}`).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (time) => new Date(time).toISOString();

/** Reserved example addresses and 555-01xx numbers: they belong to nobody. */
const PEOPLE = [
  ['ana', 'Ana Exemplo', 'public'], ['bruno', 'Bruno Teste da Silva Sauro de Albuquerque', 'public'], ['carla', 'Carla Demo', 'public'],
  ['diego', 'Diego Sample', 'friends'], ['elena', 'Elena Muestra', 'public'], ['frank', 'Frank Fictional', 'private'],
  ['grace', 'Grace Placeholder', 'public'], ['hugo', 'Hugo Vazio', null],
];
export const people = PEOPLE.map(([key, name, visibility], index) => ({
  key, name, visibility, id: seedId(`account/${key}`), subject: `${SEED}-${key}`,
  email: index % 3 === 2 ? null : `${key}@example.test`, phone: index % 3 === 0 ? null : `+1202555010${index}`,
}));
const person = (key) => people.find((entry) => entry.key === key);

const CARS = [
  ['ana', 'daily', { name: 'Ana · Civic', make: 'Honda', model: 'Civic', year: 2019, engine_type: 'gasoline', body_type: 'sedan', color: 'silver' }],
  ['ana', 'hybrid', { name: 'Ana · Prius', make: 'Toyota', model: 'Prius', year: 2012, engine_type: 'hybrid', body_type: 'hatch', color: 'white' }],
  ['bruno', 'pickup', { name: 'Caminhonete do Bruno para viagens longas de fim de semana', make: 'Ford', model: 'F-150 SuperCrew Lariat FX4', year: 2021, engine_type: 'diesel', body_type: 'pickup', color: 'black' }],
  ['carla', 'suv', { name: 'Carla · Tiguan', make: 'Volkswagen', model: 'Tiguan', year: 2020, engine_type: 'gasoline', body_type: 'suv', color: 'blue' }],
  ['diego', 'old', { name: 'Diego · Corolla 1998', make: 'Toyota', model: 'Corolla', year: 1998, engine_type: 'gasoline', body_type: 'sedan', color: 'green' }],
  ['elena', 'wagon', { name: 'Elena · Outback', make: 'Subaru', model: 'Outback', year: 2017, engine_type: 'gasoline', body_type: 'wagon', color: 'red' }],
  ['grace', 'empty', { name: 'Grace · no trips yet', make: 'Mazda', model: 'MX-5', year: 2023, engine_type: 'gasoline', body_type: 'coupe', color: 'red' }],
];

const SIGNALS = [
  ['Vehicle speed (km/h)', 'vehicle_speed', 'Vehicle Speed', 'km/h'],
  ['Engine coolant temperature (°C)', 'coolant_temp', 'Coolant Temp', '°C'],
  ['Engine RPM (rpm)', 'engine_rpm', 'Engine RPM', 'rpm'],
  ['Mass air flow (g/s)', 'maf', 'MAF', 'g/s'],
  ['Control module voltage (V)', 'battery_voltage', 'Battery Voltage', 'V'],
];
const HEADER_MAPPING = Object.fromEntries(SIGNALS.map(([key, canonical_key, label, unit]) => [key, { canonical_key, label, unit }]));
const TRIPS = [
  { days: 1, minutes: 34, speed: 41, rpm: 1500, coolant: 91, volts: 14.1 },
  { days: 3, minutes: 7, speed: 22, rpm: 1100, coolant: 74, volts: 13.9 },
  { days: 9, minutes: 126, speed: 96, rpm: 2300, coolant: 95, volts: 14.2 },
  { days: 20, minutes: 48, speed: 55, rpm: 1700, coolant: 117, volts: 14.0, dtcs: ['P0217'] },
  { days: 45, minutes: 26, speed: 37, rpm: 1400, coolant: 90, volts: 11.8, dtcs: ['P0562', 'P0420'] },
  { days: 80, minutes: 61, speed: 63, rpm: 1900, coolant: 92, volts: 14.1 },
];
/** Every status and every severity the app knows. */
const ISSUES = [
  ['coolant_temp', 'Coolant reached critical levels.', 'critical', 'active', 3],
  ['battery_voltage', 'Battery voltage is low.', 'serious', 'resolved', 4],
  ['dtc:P0420', 'P0420', 'warning', 'recurred', 4],
  ['engine_rpm', 'Idle speed is uneven.', 'easy_fix', 'ignored', 1],
];
const SERVICES = ['oil_change', 'coolant_flush', 'brake_pads_front', 'brake_pads_rear', 'brake_fluid', 'transmission_fluid', 'air_filter', 'cabin_filter',
  'spark_plugs', 'battery_12v', 'battery_hv', 'tires', 'tire_rotation', 'wheel_alignment', 'timing_belt', 'serpentine_belt', 'inspection', 'other'];

function trip(owner, carId, label, plan, index) {
  const random = randomFrom(`trip/${label}/${index}`), id = seedId(`trip/${label}/${index}`), start = ANCHOR - plan.days * DAY;
  const duration = plan.minutes * 60, samples = 90;
  const rows = Array.from({ length: samples }, (_, sample) => {
    const t_seconds = Math.round((sample * duration) / (samples - 1)), wave = Math.sin(sample / 7 + index);
    const values = [
      Math.max(0, Math.round(plan.speed * (1 + 0.5 * wave) + (random() - 0.5) * 6)),
      Math.round(Math.min(plan.coolant, 32 + sample * 2.4)),
      Math.round(plan.rpm + 450 * wave + random() * 80),
      Math.round((plan.rpm / 230 + 2.5 * wave + 3) * 100) / 100,
      Math.round((plan.volts + (random() - 0.5) * 0.2) * 100) / 100,
    ];
    return {
      id: seedId(`row/${label}/${index}/${sample}`), session_id: id, t_seconds, t_timestamp: iso(start + t_seconds * 1000), created_at: iso(start),
      data: Object.fromEntries(SIGNALS.map(([key], column) => [key, values[column]])),
    };
  });
  const summaries = SIGNALS.map(([parameter_key, canonical_key, name, unit]) => {
    const values = rows.map(({ data }) => data[parameter_key]);
    return { parameter_key, canonical_key, label: name, unit, min: Math.min(...values), max: Math.max(...values), avg: values.reduce((a, b) => a + b, 0) / values.length, count: values.length };
  });
  const fuel = {
    version: 1, source: 'obd_flow', method: 'air_flow', duration, fuelSeconds: duration, distanceSeconds: duration, coverage: 1, distanceCoverage: 1,
    litres: (summaries[3].avg * duration) / (14.7 * 745), distanceKm: (summaries[0].avg * duration) / 3600,
  };
  const columns = ['Time (s)', ...SIGNALS.map(([key]) => key)];
  const session = {
    id, user_id: owner, car_profile_id: carId, source_filename: `made-up-trip-${label.replace('/', '-')}-${index + 1}.csv`, source_file_path: null,
    source_csv: [columns.join(','), ...rows.map((row) => [row.t_seconds, ...SIGNALS.map(([key]) => row.data[key])].join(','))].join('\n'),
    session_start: iso(start), session_end: iso(start + duration * 1000), uploaded_at: iso(start), created_at: iso(start), duration_seconds: duration,
    row_count: samples, columns, summary: { summaries, headerMapping: HEADER_MAPPING, timeColumn: { type: 'seconds', key: 'Time (s)' }, fuel },
    active_dtcs: plan.dtcs ?? [], gemini_analysis: null,
  };
  return { session, rows };
}

/** The Real side, as rows per table in the order they must go in. */
export function realRows() {
  const out = { car_profiles: [], sessions: [], session_rows: [], session_flags: [], vehicle_issues: [], vehicle_issue_occurrences: [], maintenance_events: [], chat_conversations: [], chat_messages: [] };
  for (const [key, slug, car] of CARS) {
    const owner = person(key).id, label = `${key}/${slug}`, car_profile_id = seedId(`car/${label}`);
    out.car_profiles.push({ id: car_profile_id, user_id: owner, vin: null, is_admin: false, notes: 'Made-up vehicle for development.', created_at: iso(ANCHOR - 200 * DAY), ...car });
    if (slug === 'empty') continue;
    const trips = TRIPS.map((plan, index) => trip(owner, car_profile_id, label, plan, index));
    for (const { session, rows } of trips) { out.sessions.push(session); out.session_rows.push(...rows); }
    out.session_flags.push(...[['critical', 3], ['attention', 4], ['normal', 0]].map(([severity, at]) => ({
      id: seedId(`flag/${label}/${severity}`), session_id: trips[at].session.id, severity, canonical_key: 'coolant_temp', parameter_key: SIGNALS[1][0],
      message: severity === 'critical' ? 'Coolant reached critical levels.' : severity === 'attention' ? 'Coolant took long to warm up.' : 'Coolant stayed in its normal range.',
      evidence: { max: trips[at].session.summary.summaries[1].max }, resolved: severity === 'normal', created_at: trips[at].session.created_at,
    })));
    for (const [canonical_key, title, severity, status, at] of ISSUES) {
      const { session } = trips[at], id = seedId(`issue/${label}/${canonical_key}`), when = session.session_start;
      out.vehicle_issues.push({
        id, car_profile_id, user_id: owner, canonical_key, title, severity, status, first_seen_at: when, last_seen_at: when, first_session_id: session.id, last_session_id: session.id,
        resolved_at: status === 'resolved' ? iso(Date.parse(when) + 5 * DAY) : null, resolved_note: status === 'resolved' ? 'Battery replaced (made up).' : null,
        recurrence_count: status === 'recurred' ? 2 : 0, created_at: when,
      });
      out.vehicle_issue_occurrences.push({ id: seedId(`occurrence/${label}/${canonical_key}`), issue_id: id, session_id: session.id, severity, occurred_at: when, created_at: when, evidence: { source: 'made up' } });
    }
    out.maintenance_events.push(...SERVICES.map((event_type, index) => ({
      id: seedId(`service/${label}/${event_type}`), car_profile_id, user_id: owner, event_type, performed_at: iso(ANCHOR - (12 + index * 37) * DAY).slice(0, 10),
      odometer_km: 98_000 - index * 1_450, cost: index % 6 === 5 ? null : 45 + index * 23.5, currency: key === 'bruno' ? 'BRL' : key === 'elena' ? 'EUR' : 'USD',
      shop: index % 4 === 3 ? null : 'Example Garage', notes: index % 5 === 0 ? 'Made-up service record.' : null, created_at: iso(ANCHOR - (12 + index * 37) * DAY),
    })));
    const conversation_id = seedId(`chat/${label}`);
    out.chat_conversations.push({ id: conversation_id, title: 'Is my engine running hot?', user_id: owner, car_profile_id, mode: 'real', created_at: iso(ANCHOR - 19 * DAY) });
    out.chat_messages.push(...[['user', 'Is my engine running hot?'], ['assistant', 'One trip reached 117 °C, above the usual range. Check the coolant level when the engine is cold. (Made-up answer.)']].map(([role, text], index) => ({
      id: seedId(`message/${label}/${index}`), conversation_id, role, parts: [{ type: 'text', text }], created_at: iso(ANCHOR - 19 * DAY + index * 5000),
    })));
  }
  return out;
}

const TRACKS = {
  monza: { game: 'ac', name: 'monza', title: 'Monza', lengthM: 5793 },
  interlagos: { game: 'ams2', name: 'Interlagos', lengthM: 4309 },
  spa: { game: 'acc', name: 'Spa-Francorchamps', lengthM: 7004 },
  lemans: { game: 'lmu', name: 'Circuit de la Sarthe', lengthM: 13626 },
};
const RACE_CARS = {
  monza: [{ name: 'ks_ferrari_488_gt3', title: 'Ferrari 488 GT3', class: 'GT3' }, { name: 'ks_porsche_911_gt3_r_2016', title: 'Porsche 911 GT3 R', class: 'GT3' }],
  interlagos: [{ name: 'McLaren 720S GT3', class: 'GT3' }, { name: 'BMW M4 GT3', class: 'GT3' }],
  spa: [{ name: 'Mercedes-AMG GT3', class: 'GT3' }, { name: 'Audi R8 LMS GT3', class: 'GT3' }],
  lemans: [{ name: 'Porsche 963', class: 'Hypercar' }, { name: 'Ferrari 499P', class: 'Hypercar' }],
};
const WEATHER = [['dry', 24, 33], ['cloudy', 17, 20], ['rain', 13, 14], [null, null, null]];
const AIDS = [{ tcMax: 0, absMax: 0, stability: 0, idealLine: false }, { tcMax: 4, absMax: 3, stability: 0, idealLine: false }, { tcMax: 8, absMax: 8, stability: 1, autoShift: true, idealLine: true }, null];
const COMPOUNDS = ['Soft', 'Medium', 'Wet', null];

/** What each driver drove: a list of laps to build and send through the app's own upload. */
export function lapPlans(driver, skill = 0) {
  const random = randomFrom(`laps/${driver}`), plans = [];
  Object.entries(TRACKS).forEach(([slug, track], trackIndex) => ['practice', 'qualifying', 'race'].forEach((kind, kindIndex) => {
    if ((trackIndex + kindIndex + driver.length) % 2) return;
    const session = seedId(`session/${driver}/${slug}/${kind}`), count = kind === 'race' ? 5 : 4;
    const [weather, airTempC, trackTempC] = WEATHER[(trackIndex + kindIndex) % 4];
    let clock = ANCHOR - (2 + trackIndex * 6 + (2 - kindIndex) * 2) * DAY + driver.length * HOUR;
    for (let number = 1; number <= count; number++) {
      plans.push({
        track, car: RACE_CARS[slug][(driver.charCodeAt(0) + trackIndex) % 2], sessionId: session, sessionKind: kind, number, startedAt: iso(clock),
        valid: number !== 3 || kind === 'race', outLap: number === 1, inLap: number === count, skill: skill + kindIndex * 0.25 + (random() - 0.5) * 0.4, seed: Math.floor(random() * 1e6),
        ...(weather ? { weather, airTempC, trackTempC } : {}), aids: AIDS[(trackIndex + driver.length) % 4], tyreCompound: weather === 'rain' ? 'Wet' : COMPOUNDS[trackIndex],
      });
      clock += 6 * 60_000;
    }
  }));
  return plans;
}

export const handleOf = (entry) => `demo_${entry.key}`;
/** Accepted, waiting and blocked; `user_a < user_b` is the table's own rule. */
export const friendships = [['ana', 'bruno', 'accepted'], ['ana', 'carla', 'accepted'], ['carla', 'diego', 'accepted'], ['elena', 'ana', 'pending'], ['bruno', 'grace', 'pending'], ['grace', 'elena', 'blocked']].map(([from, to, status]) => {
  const [a, b] = [person(from).id, person(to).id];
  return {
    id: seedId(`friend/${from}/${to}`), user_a: a < b ? a : b, user_b: a < b ? b : a, requested_by: a, status, blocked_by: status === 'blocked' ? a : null,
    created_at: iso(ANCHOR - 15 * DAY), decided_at: status === 'pending' ? null : iso(ANCHOR - 14 * DAY),
  };
});
