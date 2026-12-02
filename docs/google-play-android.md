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

## Store listing

Use the [Play listing package](../android/store-listing/README.md) for the
three localized descriptions, shared store graphics and screenshot paths.
