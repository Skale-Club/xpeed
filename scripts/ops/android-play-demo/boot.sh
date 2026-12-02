#!/usr/bin/env bash
set -euo pipefail
export ANDROID_SERIAL=emulator-5554

# Run the standard SDK image with its own Bluetooth stack and Netsim daemon.
nohup "$ANDROID_HOME/emulator/emulator" -avd xpeed_play_demo -port 5554 \
  -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
  > "$RUNNER_TEMP/xpeed-play-demo-emulator.log" 2>&1 </dev/null &

for ((attempt=0; attempt<75; attempt++)); do
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then
    break
  fi
  sleep 2
done
if [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" != 1 ]]; then
  echo 'Android emulator did not boot.'
  exit 1
fi

adb shell wm size 1080x1920
adb shell wm density 420
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell settings put system screen_off_timeout 600000
adb shell pm list features | grep -q 'android.hardware.bluetooth_le'
adb install "$RUNNER_TEMP/xpeed-play-demo.apk"
adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN \
  -c android.intent.category.LAUNCHER club.skale.xpeed | grep -q 'club.skale.xpeed/.MainActivity'
