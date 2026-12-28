import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  native: true, start: vi.fn(), update: vi.fn(), stop: vi.fn(), waitForCar: vi.fn(),
  enableAlerts: vi.fn(), tripEvent: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => mocks }));
vi.mock('./native-ble', () => ({ isNativeApp: () => mocks.native }));
import { showBackgroundService, hideBackgroundService, waitForCar, notifyTripEvent } from './trip-service';
describe('trip notification bridge', () => {
  beforeEach(async () => { mocks.native = true; await hideBackgroundService(); vi.clearAllMocks(); });
  it('wakes a long reconnect early when Android sees the remembered adapter', async () => {
    await showBackgroundService('Xpeed', 'Reconnecting', false);
    mocks.waitForCar.mockResolvedValueOnce({ detected: true });
    expect(await waitForCar(120_000, 'AA:BB:CC:DD:EE:FF')).toBe(true);
    expect(mocks.waitForCar).toHaveBeenCalledWith({ delayMs: 120_000, deviceId: 'AA:BB:CC:DD:EE:FF' });
  });
  it('allows updates and disconnect while an alert waits for permission', async () => {
    let grant!: () => void;
    mocks.enableAlerts.mockReturnValueOnce(new Promise<void>(resolve => { grant = resolve; }));
    await showBackgroundService('Xpeed', 'Connecting');
    const notification = notifyTripEvent('start');
    await showBackgroundService('Xpeed', 'Recording');
    await hideBackgroundService();
    expect(mocks.update).toHaveBeenCalledOnce();
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.tripEvent).not.toHaveBeenCalled();
    grant();
    await notification;
    expect(mocks.tripEvent).toHaveBeenCalledWith({ kind: 'start' });
  });
  it('serializes updates and disconnect while Android is still starting the service', async () => {
    let finish!: () => void;
    mocks.start.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const starting = showBackgroundService('Xpeed', 'Connecting');
    await Promise.resolve();
    const updating = showBackgroundService('Xpeed', 'Waiting');
    const stopping = hideBackgroundService();
    finish();
    await Promise.all([starting, updating, stopping]);
    expect(mocks.start).toHaveBeenCalledOnce();
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.stop.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.start.mock.invocationCallOrder[0]);
  });
  it('sends live metrics and updates the same ongoing service', async () => {
    const trip = { vehicle: 'Prius', status: 'Recording', speed: '16', speedUnit: 'mph', distance: '2.4', distanceUnit: 'mi', startedAt: 123, active: true, acceleration: 0.8, accelerationLabel: 'Accelerating', timeLabel: 'Time', openLabel: 'Open Xpeed' };
    await showBackgroundService('Xpeed', 'Recording', true, trip);
    expect(mocks.start).toHaveBeenCalledWith({ title: 'Xpeed', text: 'Recording', awake: true, trip });
    await showBackgroundService('Xpeed', 'Waiting', false);
    expect(mocks.update).toHaveBeenCalledWith({ title: 'Xpeed', text: 'Waiting', awake: false, trip: undefined });
    await hideBackgroundService();
    expect(mocks.stop).toHaveBeenCalledOnce();
  });
  it('does not call native plugins on the web', async () => {
    mocks.native = false;
    await showBackgroundService('Xpeed', 'Recording');
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it('retries starting after a rejected native start', async () => {
    mocks.start.mockRejectedValueOnce(new Error('permission'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await showBackgroundService('Xpeed', 'Recording');
    await showBackgroundService('Xpeed', 'Recording');
    expect(mocks.start).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
