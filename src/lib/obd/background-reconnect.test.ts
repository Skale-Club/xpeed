import { expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  initialize: vi.fn(), isEnabled: vi.fn(async () => true), serial: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' } }));
vi.mock('@capacitor-community/bluetooth-le', () => ({ BleClient: native }));
vi.mock('./native-serial', () => ({
  CLASSIC_PREFIX: 'classic:', hasClassicBluetooth: () => true, connectSerialLink: native.serial,
}));
import { connectNativeLink } from './native-ble';

it('reconnects while the Activity cannot deliver another permission result', async () => {
  const adapter = { deviceId: 'classic:AA:BB' };
  native.initialize.mockRejectedValueOnce(new Error('permission denied'))
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new Error('Activity is stopped'));
  await expect(connectNativeLink(vi.fn(), [], adapter)).rejects.toThrow('permission denied');
  await connectNativeLink(vi.fn(), [], adapter);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    await connectNativeLink(vi.fn(), [], adapter);
    expect(native.serial).toHaveBeenCalledTimes(2);
    expect(native.initialize).toHaveBeenCalledTimes(2);
  } finally { vi.restoreAllMocks(); }
});
