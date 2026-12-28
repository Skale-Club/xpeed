// Android app only: the native foreground service (android/.../TripService.java)
// that keeps the connection and trip recording alive with the screen off.

import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './native-ble';
import { logObdDiagnostic } from './diagnostic-log';

export interface TripNotification {
  vehicle: string;
  status: string;
  speed: string;
  speedUnit: string;
  distance: string;
  distanceUnit: string;
  startedAt: number;
  active: boolean;
  /** Optional so existing APK/web versions remain compatible during an update. */
  state?: 'recording' | 'reconnecting' | 'waiting' | 'live';
  timeLabel?: string;
  openLabel?: string;
  acceleration?: number | null;
  accelerationLabel?: string;
}

interface ServiceOptions {
  trip?: TripNotification;
  title: string;
  text: string;
  /**
   * Keep the CPU awake (a wake lock) so the web layer can poll the car. Only
   * while a trip is recorded or the car is on: waiting for a parked car, the
   * notification alone keeps the connection alive and the phone can sleep.
   */
  awake: boolean;
}

type TripAlert = 'start' | 'end' | 'discarded';

interface TripServicePlugin {
  start(options: ServiceOptions): Promise<void>;
  enableAlerts(): Promise<void>;
  update(options: ServiceOptions): Promise<void>;
  stop(): Promise<void>;
  waitForCar(options: { delayMs: number; deviceId?: string }): Promise<{ detected: boolean }>;
  tripEvent(options: { kind: TripAlert }): Promise<void>;
}

const TripService = registerPlugin<TripServicePlugin>('TripService');

let started = false;
// Alert permission can span many status changes. Keep service operations
// independent, in order, discarding obsolete metrics instead of replaying them.
let pending = Promise.resolve();
let alerts = Promise.resolve();
let requestedAlerts = false;
let revision = 0;

/** Ordered with permission setup, independent of live-card refreshes and upload retries. */
export async function notifyTripEvent(kind: TripAlert): Promise<void> {
  if (!isNativeApp()) return;
  alerts = alerts.then(() => TripService.tripEvent({ kind })).catch(() => {
    logObdDiagnostic('trip-alert-unavailable', { kind });
  });
  return alerts;
}

/** Android can interrupt the backoff on radio presence or significant motion.
 * Only an actual ECU reading can start a trip. Older shells use the timer. */
export async function waitForCar(delayMs: number, deviceId?: string): Promise<boolean> {
  if (isNativeApp() && started) {
    try {
      const { detected } = await TripService.waitForCar({ delayMs, deviceId });
      if (detected) logObdDiagnostic('standby-wake', { reconnect: !!deviceId });
      return detected;
    } catch { /* Older APK or service no longer active. */ }
  }
  return new Promise(resolve => setTimeout(() => resolve(false), delayMs));
}

/** Show (or update) the persistent "Xpeed" notification; no-op on the web. */
export async function showBackgroundService(title: string, text: string, awake = true, trip?: TripNotification): Promise<void> {
  if (!isNativeApp()) return;
  const current = ++revision;
  pending = pending.then(async () => {
    if (current !== revision) return;
    const options = { title, text, awake, trip };
    if (started) await TripService.update(options);
    else await TripService.start(options);
    started = true;
    if (!requestedAlerts && !document.hidden) {
      requestedAlerts = true;
      alerts = alerts.then(() => TripService.enableAlerts()).catch(() => {
        logObdDiagnostic('alert-permission-unavailable', {});
      });
    }
  }).catch(err => {
    logObdDiagnostic('service-unavailable', { started, hidden: document.hidden });
    console.warn('Background service unavailable:', err);
  });
  return pending;
}

export async function hideBackgroundService(): Promise<void> {
  if (!isNativeApp()) return;
  revision++;
  pending = pending.then(async () => {
    if (!started) return;
    await TripService.stop();
    started = false;
    requestedAlerts = false;
  }).catch(err => {
    console.warn('Could not stop the background service:', err);
  });
  return pending;
}
