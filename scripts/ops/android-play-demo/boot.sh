#!/usr/bin/env bash
set -euo pipefail
export ANDROID_SERIAL=emulator-5554

log="$RUNNER_TEMP/xpeed-play-demo-emulator.log"
deadline=$((SECONDS + 180))

boot_failed() {
  printf '%s\n' "$1" >&2
  # This script finishes before the sign-in step receives any review inputs.
  tail -n 60 "$log" >&2
  exit 1
}

adb_before_deadline() {
  local limit="$1"
  shift
  local remaining=$((deadline - SECONDS))
  if ((remaining <= 0)); then return 124; fi
  if ((limit > remaining)); then limit="$remaining"; fi
  timeout --kill-after=1s "${limit}s" adb "$@"
}

# Run the standard SDK image with its own Bluetooth stack and Netsim daemon.
nohup "$ANDROID_HOME/emulator/emulator" -avd xpeed_play_demo -port 5554 \
  -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader \
  > "$log" 2>&1 </dev/null &
emulator_pid=$!

while true; do
  kill -0 "$emulator_pid" 2>/dev/null || boot_failed 'Android emulator exited before boot completed.'
  ((SECONDS < deadline)) || boot_failed 'Android emulator did not become ready within three minutes.'
  if boot="$(adb_before_deadline 5 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" && [[ "$boot" == 1 ]]; then
    break
  fi
  if ((SECONDS < deadline)); then sleep 1; fi
done

trap 'boot_failed "Pre-authentication Android setup failed on line $LINENO."' ERR
adb_before_deadline 10 shell wm size 1080x1920
adb_before_deadline 10 shell wm density 420
adb_before_deadline 10 shell input keyevent KEYCODE_WAKEUP
adb_before_deadline 10 shell wm dismiss-keyguard
adb_before_deadline 10 shell settings put system screen_off_timeout 600000
adb_before_deadline 10 shell pm list features | grep -F 'android.hardware.bluetooth_le' >/dev/null
adb_before_deadline 30 install "$RUNNER_TEMP/xpeed-play-demo.apk"
adb_before_deadline 10 shell cmd package resolve-activity --brief -a android.intent.action.MAIN \
  -c android.intent.category.LAUNCHER club.skale.xpeed | grep -F 'club.skale.xpeed/.MainActivity' >/dev/null
