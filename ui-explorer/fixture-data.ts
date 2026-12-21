import type { HarnessAnswer } from '@/harness/sim-v1';
import type { FuelEntry } from '@/lib/fuel-ledger';
import { EMPTY_VEHICLE_CARE } from '@/lib/vehicle-care';

export interface FixtureOptions {
  empty: boolean;
  loading: boolean;
  language: 'en' | 'pt-BR' | 'es-ES';
}

export function fixtureOptions(params: URLSearchParams): FixtureOptions {
  const scenario = params.get('scenario') ?? '';
  const language = params.get('lang');
  return {
    empty: scenario.endsWith('-empty'),
    loading: scenario.endsWith('-loading'),
    language: language === 'pt-BR' || language === 'es-ES' ? language : 'en',
  };
}

export function configureHarness({ empty }: FixtureOptions) {
  const environment = {
    HARNESS_NO_LAPS: empty ? '1' : '0', HARNESS_ONE_LAP: '0', HARNESS_API_DOWN: '0',
    HARNESS_NEW_DRIVER: '0', VITE_HARNESS_ADMIN: 'false',
  };
  Object.defineProperty(globalThis, '__XPEED_HARNESS_ENV__', {
    value: Object.freeze(environment),
    configurable: true,
  });
  // Vite's development env entry assigns defines once, before this fixture's boot.
  // Keep its browser-only process shim aligned with the selected frame state.
  if (typeof window !== 'undefined') {
    const browser = globalThis as unknown as { process?: { env?: Record<string, string> } };
    browser.process ??= { env: {} };
    browser.process.env ??= {};
    Object.assign(browser.process.env, environment);
  }
}

const age = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const companion = {
  version: '0.7.0',
  build: 'preview-build',
  downloadUrl: '/api/companion/download',
  sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  size: 3_458_048,
  releasedAt: '2026-11-12T15:30:00.000Z',
  minVersion: '0.6.0',
  signed: false,
};

function recentFuel(): FuelEntry {
  return {
    id: 'fixture-fuel-1', kind: 'reference', at: age(3 * 24 * 60), litres: 0,
    pricePerLitre: 0.97, totalPaid: null, currency: 'USD', odometerKm: null,
    fullTank: false, source: 'manual', region: '', sourceUrl: '', note: '',
  };
}

function companionDevices() {
  return [
    {
      id: 'fixture-device', name: 'Racing PC', created_at: '2026-11-01T00:00:00.000Z',
      last_seen_at: age(1), last_lap_at: age(35), revoked_at: null, companion_version: '0.7.0',
      last_state: 'connected', last_game: 'lmu', last_state_at: age(12),
    },
  ];
}

function responseOf(answer: HarnessAnswer) {
  if (answer.bytes) {
    return new Response(Uint8Array.from(answer.bytes).buffer, {
      status: answer.status,
      headers: { 'Content-Type': 'application/gzip' },
    });
  }
  if (answer.json === undefined) return new Response(null, { status: answer.status });
  return Response.json(answer.json, { status: answer.status });
}

function pendingResponse(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

export function mockPreviewFetch(options: FixtureOptions): typeof fetch {
  const fuel = recentFuel();
  const devices = companionDevices();
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), location.origin);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    if (url.origin !== location.origin || url.username || url.password) {
      throw new TypeError('External requests are disabled in UI Explorer.');
    }
    const unavailable = () => Response.json({ error: 'offline_fixture', retryable: false }, { status: 403 });
    if (method !== 'GET') return unavailable();
    const { pathname } = url;
    if (pathname.startsWith('/api/sim/v1/')) {
      const path = pathname.slice('/api/sim/v1'.length);
      if (path.startsWith('/__')) return unavailable();
      if (options.loading) return pendingResponse(signal);
      const { answerV1 } = await import('@/harness/sim-v1');
      return responseOf(await answerV1(method, path, Object.fromEntries(url.searchParams)));
    }
    if (pathname.startsWith('/api/sim/public/share/')) {
      const { answerPublic } = await import('@/harness/sim-v1');
      return responseOf(await answerPublic(pathname.slice('/api/sim/public/share'.length)));
    }
    if (pathname === '/api/sim/tracks' || pathname.startsWith('/api/sim/tracks/')) {
      const { answerLayouts } = await import('@/harness/sim-v1');
      const answer = await answerLayouts(method, pathname.slice('/api/sim'.length));
      return answer ? responseOf(answer) : unavailable();
    }
    if (pathname === '/api/companion/latest') return Response.json(companion);
    if (pathname === '/api/sim/devices') return Response.json({ devices: options.empty ? [] : devices });
    if (pathname === '/api/fuel' && url.searchParams.get('carId') === 'car-1') {
      return Response.json({ items: options.empty ? [] : [fuel] });
    }
    if (pathname === '/api/vehicle-care' && url.searchParams.get('carId') === 'car-1') {
      return Response.json({ state: EMPTY_VEHICLE_CARE, revision: null, lastOil: null });
    }
    if (pathname === '/api/trip-checkpoints' && url.searchParams.get('carId') === 'car-1' &&
      !url.searchParams.has('id')) return Response.json({ items: [] });
    return unavailable();
  };
}
