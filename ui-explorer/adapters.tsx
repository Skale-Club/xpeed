import { useEffect, useState, type ReactNode } from 'react';
import { QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { FixtureOptions } from './fixture-data';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    getItem: (key) => values.get(String(key)) ?? null,
    setItem: (key, value) => { values.set(String(key), String(value)); },
    removeItem: (key) => { values.delete(String(key)); },
    clear: () => { values.clear(); },
    key: (index) => [...values.keys()][index] ?? null,
  };
}

function replace(target: object, name: string, value: unknown) {
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
}

class FixtureBroadcastChannel extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) { super(); }
  postMessage() {}
  close() { this.onmessage = null; }
}

function blockedChannel() {
  throw new TypeError('External connections are disabled in UI Explorer.');
}

// The repository's fake Supabase imports a test Bluetooth installer. The
// Explorer uses the actual disconnected UI with every Bluetooth device blocked.
export function installHarnessCar() {}

export function isolateBrowserEffects() {
  replace(window, 'localStorage', memoryStorage());
  replace(window, 'sessionStorage', memoryStorage());
  replace(window, 'BroadcastChannel', FixtureBroadcastChannel);
  replace(window, 'open', () => null);
  for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'Worker', 'SharedWorker']) {
    replace(window, name, blockedChannel);
  }
  for (const name of ['Notification', 'NDEFReader', 'indexedDB', 'caches', 'cookieStore', 'RTCPeerConnection', 'webkitRTCPeerConnection']) {
    replace(window, name, undefined);
  }
  for (const name of ['clipboard', 'geolocation', 'serial', 'usb', 'mediaDevices', 'bluetooth', 'hid', 'serviceWorker',
    'share', 'wakeLock', 'mediaSession']) {
    replace(navigator, name, undefined);
  }
  replace(navigator, 'sendBeacon', () => false);
  Object.defineProperty(document, 'cookie', { get: () => '', set: () => {}, configurable: true });
  if (typeof document.execCommand === 'function') {
    const execute = document.execCommand.bind(document);
    document.execCommand = (command, showUI, value) =>
      ['copy', 'cut', 'paste'].includes(command.toLowerCase()) ? false : execute(command, showUI, value);
  }
  if (typeof HTMLElement.prototype.requestFullscreen === 'function') {
    replace(HTMLElement.prototype, 'requestFullscreen', () => Promise.reject(new Error('Fullscreen is disabled in UI Explorer.')));
  }

  const anchorOf = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  document.addEventListener('submit', (event) => event.preventDefault(), true);
  replace(HTMLFormElement.prototype, 'submit', () => {});
  document.addEventListener('click', (event) => {
    const anchor = anchorOf(event);
    if (anchor && (anchor.origin !== location.origin || anchor.target || anchor.hasAttribute('download'))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  // Internal links first go to React Router's in-memory history.
  for (const type of ['click', 'auxclick', 'contextmenu']) {
    document.addEventListener(type, (event) => {
      if (anchorOf(event)) event.preventDefault();
    });
  }
}

export async function initializeFixtureStorage(options: FixtureOptions) {
  const [{ installFakeIndexedDb }, { HARNESS_USER }, { writeModes }] = await Promise.all([
    import('@/test/fake-idb'),
    import('@/harness/seed'),
    import('@/lib/modes'),
  ]);
  installFakeIndexedDb();
  localStorage.setItem('app_language', options.language);
  localStorage.setItem('xpeed.obd.alwaysOn', 'false');
  writeModes(HARNESS_USER.id, ['real', 'virtual']);
}

function Settle({ loading }: { loading: boolean }) {
  const fetching = useIsFetching();
  const { pathname, search } = useLocation();
  useEffect(() => {
    if (fetching && !loading) return;
    let active = true;
    let frame = 0;
    const selection = new URLSearchParams(search);
    const compare = pathname === '/virtual/compare' && selection.has('a') && selection.has('b');
    const deadline = performance.now() + 20_000;
    const ready = () => {
      if (!active || window.__UI_EXPLORER_ERROR__) return;
      if (!loading && compare && !document.querySelector('[data-testid="lap-analysis"]')) {
        if (performance.now() >= deadline) {
          window.__UI_EXPLORER_ERROR__ = 'The fictional lap analysis did not finish rendering.';
          return;
        }
        frame = requestAnimationFrame(ready);
        return;
      }
      window.__UI_EXPLORER_READY__ = true;
    };
    void document.fonts.ready.then(() => {
      if (!active) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(ready);
      });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [fetching, loading, pathname, search]);
  return null;
}

export async function loadFixtureProviders(options: FixtureOptions) {
  const [
    { i18nReady, default: i18n },
    { queryClient },
    { TooltipProvider },
    { Toaster },
    { AuthProvider, useAuth },
    { SettingsProvider },
    { ModesProvider, useModes },
    { CarsProvider, useCarsContext },
    { ObdScannerProvider },
    { VehicleNotificationsProvider },
    { PageRefreshProvider },
  ] = await Promise.all([
    import('@/lib/i18n'),
    import('@/lib/query-client'),
    import('@/components/ui/tooltip'),
    import('@/components/ui/toaster'),
    import('@/contexts/AuthContext'),
    import('@/contexts/SettingsContext'),
    import('@/contexts/ModesContext'),
    import('@/contexts/CarsContext'),
    import('@/contexts/ObdScannerContext'),
    import('@/contexts/VehicleNotificationsContext'),
    import('@/contexts/PageRefreshContext'),
  ]);

  await i18nReady;
  if (i18n.language !== options.language) await i18n.changeLanguage(options.language);
  document.documentElement.lang = options.language;
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, refetchOnWindowFocus: false, refetchOnReconnect: false },
  });

  function LoadedCars({ children }: { children: ReactNode }) {
    const { mode } = useModes();
    const { loading } = useCarsContext();
    // Selecting a car happens in the provider after its initial rows load.
    const [settled, setSettled] = useState(false);
    useEffect(() => {
      if (mode !== 'real' || !loading) setSettled(true);
    }, [mode, loading]);
    if (!settled) return null;
    return (
      <ObdScannerProvider>
        <VehicleNotificationsProvider>
          <PageRefreshProvider>{children}</PageRefreshProvider>
        </VehicleNotificationsProvider>
      </ObdScannerProvider>
    );
  }

  function LoadedAccount({ children }: { children: ReactNode }) {
    const { loading, error, user } = useAuth();
    if (error) throw new Error(error);
    if (loading) return null;
    if (!user) throw new Error('The fictional driver could not be loaded.');
    return <CarsProvider><LoadedCars>{children}</LoadedCars></CarsProvider>;
  }

  return function FixtureProviders({ children, route }: { children: ReactNode; route: string }) {
    return (
      <MemoryRouter initialEntries={[route]}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <AuthProvider>
              <SettingsProvider>
                <ModesProvider>
                  <LoadedAccount>{children}<Settle loading={options.loading} /></LoadedAccount>
                </ModesProvider>
              </SettingsProvider>
            </AuthProvider>
            <Toaster />
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
  };
}
