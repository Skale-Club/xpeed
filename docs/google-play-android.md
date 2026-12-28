# Build Xpeed for Google Play

The **Android APK** workflow supports a **play_bundle** option under **Run
workflow**. Dispatch it on the commit you intend to test, with
**signing_info_only** disabled. The run uploads
**xpeed-play-aab-<run number>** containing **xpeed-play.aab**. The workflow
verifies the bundle signature before uploading the artifact. Upload the AAB
to an internal track in Play Console to validate the first release. To
dispatch from a branch that already contains the workflow change:

```sh
gh workflow run android-apk.yml --ref <branch> -f play_bundle=true
```

The app bundles the Capacitor web assets with
**VITE_ANDROID_DISTRIBUTION=play** and an empty **CAP_SERVER_URL**. It sets
**VITE_ENABLE_VIRTUAL=true** to include both Real and Virtual, and skips
PWA service worker registration. It keeps the
Xpeed application ID **club.skale.xpeed**, Android target SDK 36, branding, and
existing native Bluetooth and Google sign-in integrations. The version code
comes from **GITHUB_RUN_NUMBER**, using the same workflow sequence as the
sideload APKs. Use a new run for a new version code. Re-running an existing
workflow run retains its version code.

The Play build uses the existing CI Android PKCS12 key for upload signing
and validates the existing Google services configuration. Register the
Google Play **app signing** certificate fingerprints against
**club.skale.xpeed** in the existing Firebase/Google project. Retain the
sideload certificate registration for those installations and verify Google
sign-in on a device installed through the Play track. About Xpeed shows the
installed version and opens the Play listing. Native sign-in recovery uses
that listing as well. Google Play handles updates for this build.

Regular builds keep the signed live-site and bundled sideload APKs and
their existing release links. The Play dispatch publishes its AAB as a
workflow artifact. App distribution on Google Play is handled in Play
Console.

## Background trip recording: release checks

Play build 188 and the original `dev` scanner both called `BleClient.initialize`
on each reconnect. In the Android plugin this requests permissions through
Capacitor's `RequestMultiplePermissions` launcher. AndroidX Activity 1.11.0
removes the result callback at `ON_STOP` and delivers pending results at
`ON_START`. A retry could therefore block until the driver reopened the app,
even with Nearby devices already granted. Both Classic and BLE use this setup.
The original Play demo proved that an **existing** connection could keep
recording; it did not exercise the next drive after the adapter disappeared.

Setup is now reused for the lifetime of the bridge. `TripService` starts
after permission and adapter selection, before waiting for a connection.
While the app is minimized, the `connectedDevice` service schedules standby
and reconnect delays. Bluetooth turning on, the remembered BLE address
advertising during a long retry (Android 12+), or an optional significant
motion trigger can shorten a delay. These signals only prompt an OBD check.
The app does not store motion sensor readings. The car supplies the data
that starts a recording. No GPS or battery exemption is required.

Verify on a Play internal-track installation with an actual adapter, once
with BLE and once with Classic. Use a passenger for observations during a drive.

1. Sign in, enable automatic recording, allow Nearby devices and notifications,
   and connect once. Press Home and lock the phone **before** driving.
2. Confirm one start alert on movement (3 km/h, or the existing RPM fallback
   for a car without speed). Drive above 5 km/h for over a minute, then switch
   off. Check for one end alert. A silent, ongoing card should remain in standby.
3. Test both a powered adapter with a silent ECU (20 seconds) and an adapter
   that loses power (150 seconds of Bluetooth grace). Allow for the next
   polling/retry cycle. Staying parked with an answering ECU ends an automatic
   drive after ten minutes. Brief radio drops must keep a single recording.
4. Leave the phone locked for at least an hour. Without opening Xpeed, repeat
   the drive. Test a Bluetooth off/on cycle and an offline drive as well.
   Confirm two separate recordings with actual samples and the right car
   after sync. Upload retries must not replay the alerts.
5. Verify that a discarded short recording says so, and blocking the trip
   alerts channel leaves recording functional. Disconnect must remove the
   service and release the connection. Re-enabling automatic recording should
   find the remembered adapter. Check battery use overnight.

The Android service still uses the running Capacitor bridge for OBD and
storage. Swiping the task away, losing the app process, rebooting, or
force-stopping the app interrupts monitoring. Android can defer background
work in deep sleep, especially without a wake-up sensor. Do not advertise
unconditional 24/7 recording. The next recovery step for process loss would
require an independent recorder and safe ownership of pending trips;
restarting only the notification would give a false indication of coverage.

## Store listing

Use the [Play listing package](../android/store-listing/README.md) for the
three localized descriptions, shared store graphics and screenshot paths.
