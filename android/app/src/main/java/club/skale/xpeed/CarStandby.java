package club.skale.xpeed;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.hardware.TriggerEvent;
import android.hardware.TriggerEventListener;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;

import java.util.Collections;
import java.util.function.Consumer;

/**
 * One interruptible sleep in the scanner loop. All state lives on the service
 * main thread. Handler time pauses in deep sleep; the optional wake-up sensor
 * and filtered radio callback can wake us without a permanent CPU lock.
 * Neither signal is evidence of a trip. No sensor values leave this class.
 */
final class CarStandby {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Context context;
    private final SensorManager sensors;
    private final BluetoothManager bluetooth;
    private final PowerManager.WakeLock probe;
    private Wait current;
    private long nextMotionAt;

    CarStandby(Context context) {
        this.context = context;
        sensors = context.getSystemService(SensorManager.class);
        bluetooth = context.getSystemService(BluetoothManager.class);
        probe = context.getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xpeed:adapter-probe");
        probe.setReferenceCounted(false);
    }

    void start(int delayMs, String deviceId, Consumer<Boolean> callback) {
        cancel();
        current = new Wait(callback);
        current.arm(delayMs, deviceId);
    }

    void cancel() {
        if (current != null) current.finish(false);
        if (probe.isHeld()) probe.release();
    }

    private final class Wait extends TriggerEventListener {
        final Consumer<Boolean> callback;
        final Runnable timeout = () -> finish(false);
        final ScanCallback presence = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) {
                wake();
            }
        };
        BroadcastReceiver radio;
        Sensor motion;
        BluetoothLeScanner scanner;

        Wait(Consumer<Boolean> callback) {
            this.callback = callback;
        }

        @SuppressLint("MissingPermission")
        void arm(int delayMs, String deviceId) {
            main.postDelayed(timeout, delayMs);
            // Significant motion is a one-shot hardware wake-up trigger. It
            // needs no continuous accelerometer stream or activity history.
            try {
                if (delayMs >= 4000 && sensors != null && SystemClock.elapsedRealtime() >= nextMotionAt) {
                    motion = sensors.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION);
                }
                if (motion != null) sensors.requestTriggerSensor(this, motion);
            } catch (RuntimeException ignored) { motion = null; }

            // The OS filters for just the remembered BLE address during long
            // backoffs. No discovery for Classic, or location access on older OSes.
            if (deviceId == null || bluetooth == null) return;
            try {
                BluetoothAdapter adapter = bluetooth.getAdapter();
                if (adapter == null) return;
                if (!adapter.isEnabled()) {
                    // Bluetooth broadcasts come from a privileged process outside
                    // our UID. Only accept the protected system state transition.
                    radio = new BroadcastReceiver() {
                        @Override public void onReceive(Context context, Intent intent) {
                            if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(intent.getAction())
                                    && intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1) == BluetoothAdapter.STATE_ON) {
                                wake();
                            }
                        }
                    };
                    ContextCompat.registerReceiver(context, radio, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED),
                            ContextCompat.RECEIVER_EXPORTED);
                    return;
                }
                if (delayMs < 30_000 || Build.VERSION.SDK_INT < 31 || !BluetoothAdapter.checkBluetoothAddress(deviceId)) return;
                scanner = adapter.getBluetoothLeScanner();
                if (scanner == null) return;
                ScanFilter filter = new ScanFilter.Builder().setDeviceAddress(deviceId).build();
                ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_POWER).build();
                scanner.startScan(Collections.singletonList(filter), settings, presence);
            } catch (RuntimeException ignored) { scanner = null; } // Bluetooth disabled or permission revoked
        }

        @Override public void onTrigger(TriggerEvent event) {
            wake();
        }

        void wake() {
            if (Looper.myLooper() == main.getLooper()) finish(true);
            else main.post(() -> finish(true));
        }

        @SuppressLint("MissingPermission")
        void finish(boolean detected) {
            if (current != this) return;
            current = null;
            main.removeCallbacks(timeout);
            if (motion != null) {
                try { sensors.cancelTriggerSensor(this, motion); } catch (RuntimeException ignored) { }
            }
            if (scanner != null) {
                try { scanner.stopScan(presence); } catch (RuntimeException ignored) { }
            }
            if (radio != null) {
                try { context.unregisterReceiver(radio); } catch (IllegalArgumentException ignored) { }
            }
            // Allow a radio connection and a vehicle probe to finish. The next
            // standby wait releases this early; live recording has its own lock.
            if (detected) {
                // Walking with the phone must not cause continuous probes.
                nextMotionAt = SystemClock.elapsedRealtime() + 60_000L;
                probe.acquire(35_000L);
            }
            callback.accept(detected);
        }
    }
}
