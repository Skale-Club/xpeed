// xpeed-mcp get_live_trip: the drive in progress, from the chunks the phone uploads every 15 s.
import { describe, expect, it } from 'vitest';
import {
  MAX_CHUNKS, STALE_AFTER_MS, chunkFiles, liveStatus, pickLatest, recordingFolders, summarizeLiveTrip, type LiveSample,
} from '../../supabase/functions/xpeed-mcp/live-trip';
import { pidHeader, LIVE_PIDS } from './obd/pids';

const SPEED = 'Vehicle speed (km/h)', RPM = 'Engine RPM (rpm)', COOLANT = 'Engine coolant temperature (°C)';
const start = Date.parse('2026-12-28T14:00:00Z');
const sample = (t: number, speed: number | null, rpm: number | null = 1500, coolant: number | null = null): LiveSample =>
  ({ t, values: { [SPEED]: speed, [RPM]: rpm, ...(coolant == null ? {} : { [COOLANT]: coolant }) } });

describe('get_live_trip reads the names the recorder writes', () => {
  it('uses the speed, RPM and coolant headers of the standard PIDs', () => {
    const headers = LIVE_PIDS.map(pidHeader);
    expect(headers).toEqual(expect.arrayContaining([SPEED, RPM, COOLANT]));
  });
  it('keeps recording folders and chunk files only', () => {
    expect(recordingFolders(['20df81dd-ce3b-8466-bafc-98fe9963717b', 'notes.txt'])).toEqual(['20df81dd-ce3b-8466-bafc-98fe9963717b']);
    expect(chunkFiles(['meta.json', '000000050.json', '000000000.json'])).toEqual({ files: ['000000000.json', '000000050.json'], skipped: 0 });
  });
  it('reads only the newest chunks of a very long drive', () => {
    const names = Array.from({ length: MAX_CHUNKS + 5 }, (_, i) => `${String(i * 50).padStart(9, '0')}.json`);
    const { files, skipped } = chunkFiles(names);
    expect(skipped).toBe(5);
    expect(files[0]).toBe('000000250.json');
  });
});

describe('which trip and its status', () => {
  it('takes the recording the phone sent to last', () => {
    const a = { id: 'a', meta: { startedAt: start, lastSeen: start + 60_000 } };
    const b = { id: 'b', meta: { startedAt: start - 3_600_000, endedAt: start - 60_000, lastSeen: start - 60_000 } };
    expect(pickLatest([b, a])?.id).toBe('a');
    expect(pickLatest([])).toBeNull();
  });
  it('is recording, stale when the phone went quiet, or ended', () => {
    expect(liveStatus({ startedAt: start, lastSeen: start }, start + 15_000)).toBe('recording');
    expect(liveStatus({ startedAt: start, lastSeen: start }, start + STALE_AFTER_MS + 1)).toBe('stale');
    expect(liveStatus({ startedAt: start, endedAt: start + 1, lastSeen: start }, start + 15_000)).toBe('ended');
  });
});

describe('summary of the drive so far', () => {
  // 0–60 s at 60 km/h is 1 km; a 30 s gap is not driving; then idle.
  const first = Array.from({ length: 61 }, (_, i) => sample(i, 60, 2000, 80 + i / 10));
  const second = [sample(91, 0, 800), sample(92, 0, null)];
  const meta = { startedAt: start, lastSeen: start + 95_000, columns: [SPEED, RPM, COOLANT], faultCodes: { stored: ['P0455'], pending: ['P0441'], checked: true } };
  const trip = summarizeLiveTrip('rec', meta, [{ offset: 61, samples: second }, { offset: 0, samples: first }], start + 100_000);

  it('says how long, how far and how fresh', () => {
    expect(trip).toMatchObject({ status: 'recording', elapsed_seconds: 100, data_seconds: 92, samples: 63, seconds_since_update: 5, distance_km: 1, moving_seconds: 60 });
    expect(trip).not.toHaveProperty('partial');
  });
  it('gives each sensor its latest value, its age and min/avg/max', () => {
    const rpm = trip.sensors.find((s) => s.name === RPM)!;
    expect(rpm).toMatchObject({ now: 800, seconds_old: 1, min: 800, max: 2000 });
    expect(trip.sensors.find((s) => s.name === COOLANT)).toMatchObject({ now: 86, seconds_old: 32, min: 80 });
  });
  it('keeps the last minute short and carries the fault codes', () => {
    expect(trip.last_minute.length).toBeLessThanOrEqual(13);
    expect(trip.last_minute.at(-1)).toEqual({ t: 92, speed_kmh: 0, rpm: null });
    expect(trip.fault_codes).toEqual({ stored: ['P0455'], pending: ['P0441'], permanent: [], read_worked: true });
  });
  it('flags missing chunks instead of hiding them', () => {
    const holed = summarizeLiveTrip('rec', meta, [{ offset: 0, samples: first }, { offset: 200, samples: second }], start + 100_000);
    expect(holed.partial).toBeTruthy();
  });
});
