# Xpeed Android foreground-service declaration demo

The workflow is manual and defaults to off. Dispatch **Android Play foreground service demo** on a trusted release commit on `dev` or `main`, with `capture` enabled. GitHub must know the workflow from the default branch first. The evidence identifies the checked-out commit. Use the commit for the Play submission under review.

The workflow builds the bundled `assembleRelease` variant using the same signing and public Firebase client configuration as the APK workflow. It uses the existing repo signing configuration and removes the temporary keystore before launching the emulator. It publishes neither an app binary nor a Play release.

Configure `XPEED_PLAY_REVIEW_PHONE` as the authorized fictional +1 phone number and `XPEED_PLAY_REVIEW_CODE` as its six-digit Firebase fictional-phone verifier. The verifier is passed only to the AVD interaction step. Use an ordinary reviewer with Real mode available and an existing sample vehicle so a clean install can reach Live without creating a car. If onboarding appears, the driver finishes Racing games setup and enables Real in Settings to bypass vehicle creation through supported screens. It checks that automatic trip recording is off before the video starts, and leaves the visible Terms of Use banner untouched because private vehicle diagnostics are available without publishing. The verifier reaches the ordinary native login UI through in-memory UiAutomator JSON-RPC over the local ADB connection. RPC debug logging is disabled and the driver waits for signed-in text selectors without requesting a UI hierarchy during verification. If Play Integrity or Firebase verification rejects the emulator, the job stops during sign-in. This workflow has no test-auth override. The optional approve_chrome_first_run dispatch input defaults off and requires explicit authorization to accept Chrome Terms through Use without an account on its exact first-run Android screen. The runner can choose that control once. Google account sign-in, Chrome sync and verification challenges remain on their normal paths.

The SDK's Android 35 Google APIs emulator runs Xpeed unchanged. A host-side Bumble peripheral uses the emulator's Android Netsim transport to advertise **Simulated ELM327**. It exposes the ELM-style GATT serial service and responds to a small set of ELM327 requests. Ignition starts off, then changes to on so Xpeed's waiting and live screens are both observable. The fixture responds with stationary speed and deliberately has no VIN, so the demonstration does not need to submit a fabricated drive or register a car.

UIAutomator reads the accessibility hierarchy and taps actual UI controls. The successful recording shows the real connect action, Android permissions/chooser, live polling, the foreground notification while the app is backgrounded, and the in-app Disconnect confirmation. The runner cross-checks Android's active service and notification with the host fixture's real late polling and GATT disconnect events.

Recording begins after normal sign-in and after opening Live. The only artifacts on success are a labelled MP4 and a JSON file with the verified assertions. The label explicitly identifies simulated Bluetooth and telemetry. Raw screen footage, UI trees, credential/config files, logs and the signed APK stay out of artifacts. Inspect the resulting video before hosting it on a reviewer-accessible URL. The video demonstrates the app's real BLE and Android lifecycle through a virtual peer, with no claim about a physical adapter.

Reference material

- [Google Play foreground service declaration](https://support.google.com/googleplay/android-developer/answer/13392821?hl=en)
- [Android Emulator network capabilities](https://developer.android.com/studio/run/emulator-networking)
- [Bumble on Android Netsim](https://google.github.io/bumble/platforms/android.html)
- [ADB screen recording documentation](https://developer.android.com/tools/adb)

Optional Store screenshots

Enable the separate screenshot input to capture from the same authenticated APK. The driver opens the 34-minute Real trip and the Laguna Seca Virtual session in English, Brazilian Portuguese and Spanish through Settings. It exports six unedited 1080 × 1920 PNGs and their checksums only if every locale and record is verified. The receipt records whether the foreground service was verified in the same run. Native artifacts are separate from mobile-browser previews. Review the exported images before replacing existing Store materials.

## Verified local fallback

The hosted emulator can encounter a Firebase image challenge during normal sign-in. On December 2, 2026, an official Android API 36 Google Play AVD on Windows completed normal sign-in and captured both artifacts from the upload-signed universal APK derived from Play bundle 188. The challenge and any sign-in screens stay outside the recording.

Use an already signed-in dedicated AVD. Confirm the app source and APK digest in a private receipt, select the explicit ADB serial, and pass that serial to the driver and UiAutomator. Start the fixture through the local Netsim gRPC endpoint; on Windows Bumble discovers it in the local AppData temporary directory. Call `capture.capture` with a private working directory after connecting UiAutomator. Apply the simulation label using FFmpeg in that directory, where a relative label and font path avoid Windows drive-letter escaping. Verify the H.264 file and compare the video and APK digests with the assertion receipt before sharing the labelled video. Keep the raw footage, fixture logs, AVD state and authentication inputs private.

The Android WebView may expose the named recording control as a toggle without an accessibility checked state. The driver checks the rendered thumb and track in that case. The native chooser can include the fixture MAC before its name, and the Disconnect action may be below the gauges. The driver accounts for these UI differences before declaring success.
