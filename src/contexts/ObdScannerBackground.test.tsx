import { act, cleanup, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createFakeCar, VIN } from '@/test/fake-car';
import { installFakeIndexedDb } from '@/test/fake-idb';
import { listTripCopies } from '@/lib/obd/trip-store';
import { ObdScannerProvider, useObd } from './ObdScannerContext';

const android = vi.hoisted(() => ({
  start: vi.fn(), update: vi.fn(), stop: vi.fn(), tripEvent: vi.fn(), enableAlerts: vi.fn(),
  waitForCar: vi.fn(({ delayMs }: { delayMs: number }) =>
    new Promise(resolve => setTimeout(() => resolve({ detected: false }), delayMs))),
}));
const ble = vi.hoisted(() => ({
  initialize: vi.fn(async () => { if (document.hidden) throw Error('Activity stopped'); }),
  isEnabled: vi.fn(async () => true), connect: vi.fn(), disconnect: vi.fn(),
  getServices: vi.fn(), startNotifications: vi.fn(), stopNotifications: vi.fn(), write: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => android,
}));
vi.mock('@capacitor-community/bluetooth-le', () => ({ BleClient: ble }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('@/contexts/CarsContext', () => ({
  useCarsContext: () => ({ cars: [{ id: 'car', vin: VIN }], selectedCarId: 'car', loading: false }),
}));
vi.mock('@/lib/db', () => ({ findSessionStartedAt: async () => null }));
vi.mock('@/hooks/use-wake-lock', () => ({ useScreenWakeLock: vi.fn() }));

it('records two offline drives while hidden, including a power cycle of the remembered BLE adapter', async () => {
  const car = createFakeCar();
  const radio = car.device.gatt;
  const [service] = await radio.getPrimaryServices();
  const [serial] = await service.getCharacteristics();
  let drop!: () => void;
  let receive: ((data: DataView) => void) | undefined;
  serial.addEventListener('characteristicvaluechanged', () => receive?.(serial.value!));
  ble.connect.mockImplementation(async (_address, onDrop) => {
    drop = onDrop;
    await radio.connect();
  });
  ble.disconnect.mockImplementation(async () => radio.disconnect());
  ble.getServices.mockResolvedValue([{ uuid: service.uuid, characteristics: [serial] }]);
  ble.startNotifications.mockImplementation(async (_id, _service, _char, cb) => { receive = cb; });
  ble.stopNotifications.mockImplementation(async () => { receive = undefined; });
  ble.write.mockImplementation(async (_id, _service, _char, view: DataView) => {
    await (serial as unknown as { writeValue(data: Uint8Array): Promise<void> }).writeValue(new Uint8Array(view.buffer));
  });
  const idb = installFakeIndexedDb();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  localStorage.setItem('xpeed.obd.adapter', JSON.stringify({ id: 'AA:BB:CC:DD:EE:FF' }));
  vi.useFakeTimers();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  let state!: ReturnType<typeof useObd>;
  const Probe = () => { state = useObd(); return null; };
  try {
    car.setCarOn(false);
    render(<ObdScannerProvider><Probe /></ObdScannerProvider>);
    await tick(200);
    expect(android.start).toHaveBeenCalledOnce();
    expect(state.status).toBe('waiting');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < 2; i++) {
      if (i) {
        ble.isEnabled.mockResolvedValue(false);
        act(() => drop());
        await tick(100);
        expect(state.status).toBe('reconnecting');
        // The phone sleeps for two hours. Its next retry sees a long
        // backoff, then the native radio callback wakes the scanner early.
        vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
        let wake!: () => void;
        android.waitForCar.mockImplementationOnce(() => new Promise(resolve => {
          wake = () => resolve({ detected: true });
        }));
        await tick(5000);
        expect(android.waitForCar).toHaveBeenLastCalledWith({ delayMs: 120_000, deviceId: 'AA:BB:CC:DD:EE:FF' });
        ble.isEnabled.mockResolvedValue(true);
        wake();
      }
      car.setCarOn(true);
      car.setVoltage('14.1V');
      await tick(i ? 200 : 4050);
      expect(state.recording?.active).toBe(true);
      vi.setSystemTime(Date.now() + 70_000);
      await tick(50);
      car.setCarOn(false);
      car.setVoltage('12.4V');
      await tick(25_000);
      expect(state.recording).toBeNull();
      expect(state.status).toBe('waiting');
    }
    expect(ble.initialize).toHaveBeenCalledOnce();
    expect(ble.connect).toHaveBeenCalledTimes(2);
    expect(android.waitForCar).toHaveBeenCalled();
    expect(android.tripEvent.mock.calls.map(([event]) => event.kind)).toEqual(['start', 'end', 'start', 'end']);
    expect(android.stop).not.toHaveBeenCalled();
    act(() => state.disconnect());
    await tick(1);
    expect(android.stop).toHaveBeenCalledOnce();
    expect(state.status).toBe('idle');
    act(() => state.setAlwaysOn(false));
    await tick(1000);
    expect(ble.connect).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
    visibility.mockRestore();
    act(() => state.setAlwaysOn(true));
    await tick(200);
    expect(state.status).toBe('waiting');
    expect(ble.connect).toHaveBeenCalledTimes(3);
    act(() => state.disconnect());
    await tick(1);
    vi.useRealTimers();
    expect(await listTripCopies()).toHaveLength(2);
  } finally {
    cleanup();
    idb.uninstall();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  }
});
