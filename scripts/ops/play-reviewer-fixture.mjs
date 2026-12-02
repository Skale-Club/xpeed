import { createHash } from 'node:crypto';

export const REVIEWER = Object.freeze({
  accountId: 'a295da3d-c12e-454e-8b84-439af672fef2',
  phone: '+12025550148',
  issuer: 'https://securetoken.google.com/skaleclub',
  subject: 'xpeed-play-review-20261202',
});

function fixtureId(label) {
  const hash = createHash('sha256').update('xpeed-play-review-20261202/' + label).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

const anchor = Date.parse('2026-12-02T00:00:00Z');
const ago = (hours) => new Date(anchor - hours * 3_600_000).toISOString();
const endOf = (start, seconds) => new Date(Date.parse(start) + seconds * 1000).toISOString();
const signals = [
  ['Vehicle speed (km/h)', 'vehicle_speed', 'Vehicle Speed', 'km/h'],
  ['Engine coolant temperature (°C)', 'coolant_temp', 'Coolant Temp', '°C'],
  ['Engine RPM (rpm)', 'engine_rpm', 'Engine RPM', 'rpm'],
  ['Mass air flow (g/s)', 'maf', 'MAF', 'g/s'],
];
const headerMapping = Object.fromEntries(signals.map(([key, canonical_key, label, unit]) => [
  key, { canonical_key, label, unit },
]));

export function makeReviewerFixture() {
  const user_id = REVIEWER.accountId;
  const car_profile_id = fixtureId('car');
  const car = {
    id: car_profile_id, user_id, name: 'Demo · Fictional Toyota Prius', make: 'Toyota',
    model: 'Prius', year: 2010, engine_type: 'hybrid', vin: null, is_admin: false,
    notes: 'Synthetic vehicle for app review. No live customer data.', created_at: ago(24 * 90),
  };
  const sessionRows = [];
  const sessions = [
    { hours: 3, minutes: 34, speed: 41, rpm: 1300, coolant: 118 },
    { hours: 48, minutes: 18, speed: 33, rpm: 1100, coolant: 92 },
    { hours: 144, minutes: 52, speed: 58, rpm: 1500, coolant: 95 },
  ].map(({ hours, minutes, speed, rpm, coolant }, index) => {
    const id = fixtureId('trip-' + index);
    const start = ago(hours);
    const duration = minutes * 60;
    const rows = Array.from({ length: 60 }, (_, sample) => {
      const t_seconds = Math.round(sample * duration / 59);
      const readings = [
        Math.max(0, Math.round(speed + 20 * Math.sin(sample / 6))),
        Math.min(coolant, 40 + sample * 2),
        Math.round(rpm + 500 * Math.sin(sample / 4)),
        Math.round((rpm / 250 + 2 * Math.sin(sample / 5)) * 100) / 100,
      ];
      return {
        id: fixtureId(['row', index, sample].join('-')), session_id: id, t_seconds,
        t_timestamp: endOf(start, t_seconds), created_at: start,
        data: Object.fromEntries(signals.map(([key], column) => [key, readings[column]])),
      };
    });
    sessionRows.push(...rows);
    const summaries = signals.map(([parameter_key, canonical_key, label, unit]) => {
      const values = rows.map(({ data }) => data[parameter_key]);
      return { parameter_key, canonical_key, label, unit, min: Math.min(...values), max: Math.max(...values),
        avg: values.reduce((sum, value) => sum + value, 0) / values.length, count: values.length };
    });
    const fuel = {
      version: 1, source: 'obd_flow', method: 'air_flow', duration, fuelSeconds: duration,
      distanceSeconds: duration, coverage: 1, distanceCoverage: 1,
      litres: summaries[3].avg * duration / (14.7 * 745), distanceKm: summaries[0].avg * duration / 3600,
    };
    const columns = ['Time (s)', ...signals.map(([key]) => key)];
    const lines = rows.map(({ t_seconds, data }) => [t_seconds, ...signals.map(([key]) => data[key])].join(','));
    return {
      id, user_id, car_profile_id, source_filename: 'fictional-trip-' + (index + 1) + '.csv',
      source_csv: [columns.join(','), ...lines].join('\n'), source_file_path: null,
      session_start: start, session_end: endOf(start, duration), uploaded_at: start, created_at: start,
      duration_seconds: duration, row_count: rows.length, columns,
      summary: { summaries, headerMapping, timeColumn: { type: 'seconds', key: 'Time (s)' }, fuel },
      active_dtcs: index === 0 ? ['P0420'] : [],
      gemini_analysis: null,
    };
  });
  const session_id = sessions[0].id;
  const start = sessions[0].session_start;
  const title = 'Coolant reached critical levels.';
  const evidence = { max: 118, avg: sessions[0].summary.summaries[1].avg };
  const range = {
    car_profile_id, user_id, first_seen_at: start, last_seen_at: start,
    first_session_id: session_id, last_session_id: session_id, created_at: start,
  };
  const issues = [
    { id: fixtureId('issue-coolant'), canonical_key: 'coolant_temp', title, severity: 'critical', status: 'active', ...range },
    { id: fixtureId('issue-dtc'), canonical_key: 'dtc:P0420', title: 'P0420', severity: 'serious', status: 'active', ...range },
  ];
  return {
    car_profiles: [car],
    sessions,
    session_rows: sessionRows,
    session_flags: [{
      id: fixtureId('flag'), session_id, severity: 'critical', canonical_key: 'coolant_temp',
      parameter_key: 'Engine coolant temperature (°C)', message: title, evidence, resolved: false, created_at: start,
    }],
    vehicle_issues: issues,
    vehicle_issue_occurrences: issues.map((issue) => ({
      id: fixtureId('occurrence-' + issue.canonical_key), issue_id: issue.id,
      session_id, severity: issue.severity, occurred_at: start, created_at: start,
      evidence: issue.canonical_key === 'coolant_temp' ? evidence : { code: 'P0420' },
    })),
    maintenance_events: [{
      id: fixtureId('maintenance'), car_profile_id, user_id, event_type: 'oil_change',
      performed_at: ago(24 * 12).slice(0, 10), odometer_km: 182400, cost: 62,
      currency: 'USD', shop: 'Demo workshop', notes: 'Synthetic service record.',
      created_at: ago(24 * 12),
    }],
  };
}

export function reviewerFuelObjects() {
  const carId = fixtureId('car');
  return [
    { hours: 2, litres: 32, totalPaid: 36, odometerKm: 182904 },
    { hours: 60, litres: 34, totalPaid: 37.4, odometerKm: 182650 },
  ].map(({ hours, litres, totalPaid, odometerKm }, index) => {
    const id = fixtureId('fuel-' + index);
    return {
      bucket: 'vehicle-fuel-records',
      path: [REVIEWER.accountId, carId, id + '.json'].join('/'),
      contentType: 'application/json',
      data: { id, kind: 'fill', at: ago(hours), litres, totalPaid, pricePerLitre: totalPaid / litres,
        currency: 'USD', odometerKm, fullTank: true, source: 'receipt', region: '', sourceUrl: '',
        note: 'Synthetic fill-up for app review.' },
    };
  });
}
