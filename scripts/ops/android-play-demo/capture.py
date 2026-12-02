"""Drive Xpeed and Android using UIAutomator's accessibility hierarchy on a CI AVD."""
from contextlib import suppress
import json
import logging
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from adapter import DEVICE_ADDRESS, DEVICE_NAME

SERIAL = "emulator-5554"
ADB = ["adb", "-s", SERIAL]
APP = "club.skale.xpeed"
SERVICE_COMPONENTS = {f"{APP}/.TripService", f"{APP}/{APP}.TripService"}
REMOTE_VIDEO = "/sdcard/xpeed-play-demo.mp4"
LABEL = "Android emulator · simulated Bluetooth adapter and telemetry"
BLE_CHOOSER_LABELS = (DEVICE_NAME, f"[{DEVICE_ADDRESS}] {DEVICE_NAME}")
ui = None


class DemoError(Exception):
    pass


def run(args, timeout=20, check=True):
    try:
        process = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise DemoError("A runner command timed out or could not execute.") from None
    if check and process.returncode:
        # Never interpolate arguments, stderr or raw UI hierarchies. During
        # authentication they can contain the review code or phone number.
        raise DemoError("A runner command failed.")
    return process.stdout


def adb(*args, **options):
    return run([*ADB, *args], **options)


def view():
    try:
        return ET.fromstring(ui.dump_hierarchy())
    except (ET.ParseError, UnicodeError):
        return None


def locate(tree, labels=(), resource="", klass="", package=""):
    if tree is None:
        return None
    for node in tree.iter("node"):
        values = node.attrib
        if values.get("enabled") == "false":
            continue
        if labels and not set(labels).intersection([values.get("text"), values.get("content-desc")]):
            continue
        if resource and not values.get("resource-id", "").endswith(resource):
            continue
        if klass and values.get("class") != klass:
            continue
        if package and values.get("package") != package:
            continue
        coords = [int(part) for part in re.findall(r"-?\d+", values.get("bounds", ""))]
        if len(coords) == 4 and coords[2] > coords[0] and coords[3] > coords[1]:
            return ((coords[0] + coords[2]) // 2, (coords[1] + coords[3]) // 2)
    return None


def wait(label, condition, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = condition()
        if value:
            return value
        time.sleep(0.4)
    raise DemoError(f"Timed out during {label}.")


def find(*labels, resource="", klass="", package=""):
    return locate(view(), labels, resource=resource, klass=klass, package=package)


def tap_at(point):
    adb("shell", "input", "tap", *map(str, point))


def tap(stage, *labels, resource="", klass="", seconds=25):
    tap_at(wait(stage, lambda: find(*labels, resource=resource, klass=klass), seconds))


def set_focused_sign_in_text(value):
    # UiObject.set_text calls UiAutomator's setText JSON-RPC directly over the
    # ADB connection. Avoid send_keys, shell input and subprocess arguments.
    try:
        changed = ui(packageName=APP, className="android.widget.EditText", focused=True).set_text(value, timeout=5)
    except Exception:
        raise DemoError("Native sign-in input could not be set.") from None
    if changed is False:
        raise DemoError("Native sign-in input was refused.")


PHONE_ERRORS = {
    "invalid_phone": "Enter a valid phone number.",
    "sms_failed": "We couldn't send the SMS. Check the number and try again.",
    "unavailable": "Signing in by phone is not available yet. Use Google for now.",
    "generic": "Something went wrong. Try again.",
}
FIREBASE_ERRORS = (
    "ERROR_INVALID_PHONE_NUMBER", "ERROR_TOO_MANY_REQUESTS", "ERROR_QUOTA_EXCEEDED",
    "ERROR_OPERATION_NOT_ALLOWED", "ERROR_APP_NOT_AUTHORIZED", "ERROR_INVALID_APP_CREDENTIAL",
    "ERROR_MISSING_CLIENT_IDENTIFIER", "ERROR_CAPTCHA_CHECK_FAILED", "ERROR_NETWORK_REQUEST_FAILED",
    "ERROR_WEB_CONTEXT_CANCELED", "ERROR_WEB_INTERNAL_ERROR", "ERROR_WEB_NETWORK_REQUEST_FAILED",
    "ERROR_MISSING_RECAPTCHA_TOKEN", "ERROR_INVALID_RECAPTCHA_TOKEN",
    "MISSING_CLIENT_IDENTIFIER", "CAPTCHA_CHECK_FAILED", "INVALID_APP_CREDENTIAL",
    "FirebaseAuthMissingActivityForRecaptchaException",
    "auth/invalid-phone-number", "auth/too-many-requests", "auth/quota-exceeded",
    "auth/operation-not-allowed", "auth/configuration-not-found", "auth/unauthorized-domain",
    "auth/app-not-authorized", "auth/captcha-check-failed", "auth/network-request-failed",
    "auth/invalid-app-credential",
)


CHROME_SCREEN_MARKERS = {
    "welcome_to_chrome": r"\bWelcome to Chrome\b",
    "make_chrome_your_own": r"\bMake Chrome your own\b",
    "use_without_account": r"\bUse without an account\b",
    "accept_and_continue": r"\bAccept (?:&|and) continue\b",
    "continue_without_account": r"\bContinue without an account\b",
    "no_thanks": r"\bNo thanks\b",
    "not_now": r"\bNot now\b",
    "terms": r"\bTerms of (?:Service|Use)\b",
    "by_continuing": r"\bBy continuing\b",
    "verification": r"\b(?:verification|verify (?:that|you|your))\b",
    "captcha": r"\b(?:reCAPTCHA|CAPTCHA|not a robot)\b",
    "captcha_checkbox_prompt": r"\bI[’']m not a robot\b",
    "captcha_image_prompt": r"\bSelect all (?:images|squares)\b",
    "captcha_verify_action": r"^Verify$",
    "captcha_try_again": r"^Try again$",
    "missing_initial_state": r"\bMissing initial state\b",
    "return_to_app": r"\b(?:Return to (?:the )?app|Back to (?:the )?app)\b",
    "open_app": r"\b(?:Open (?:the )?app|Open (?:in )?Xpeed)\b",
}


def chrome_screen_markers(tree):
    if tree is None:
        return []
    # Access only known Chrome marker categories. Never export the text itself.
    values = [node.get(field, "") for node in tree.iter("node") if node.get("package") == "com.android.chrome"
              for field in ("text", "content-desc")]
    return [marker for marker, pattern in CHROME_SCREEN_MARKERS.items()
            if any(re.search(pattern, value, re.IGNORECASE) for value in values)]


def summarize_phone_timeout(tree, activities, logs):
    label_visible = bool(locate(tree, ("Enter the code",), package=APP))
    edit_visible = label_visible and bool(locate(tree, klass="android.widget.EditText", package=APP))
    ui_errors = [category for category, label in PHONE_ERRORS.items() if locate(tree, (label,), package=APP)]
    if tree is not None and any(
        node.get("package") == APP and any(
            re.fullmatch(r"Wait \d+s before asking for another code\.", node.get(field, ""))
            for field in ("text", "content-desc")
        ) for node in tree.iter("node")
    ):
        ui_errors.append("wait")
    focused = [line for line in activities.splitlines()
               if re.match(r"\s*(?:topResumedActivity|mResumedActivity)\s*[:=]", line)]
    return {
        "code_form_label": label_visible,
        "code_form_edit_text": edit_visible,
        "phone_error_labels": ui_errors,
        "chrome_foreground": any(re.search(r"(?<![\w.])com\.android\.chrome/", line) for line in focused),
        "chrome_screen_markers": chrome_screen_markers(tree),
        "firebase_recaptcha_foreground": any(
            re.search(r"/com\.google\.firebase\.auth\.internal\.RecaptchaActivity(?=[\s}])", line)
            for line in focused
        ),
        "firebase_codes": [code for code in FIREBASE_ERRORS
                           if re.search(r"(?<![\w/-])" + re.escape(code) + r"(?![\w/-])", logs)],
    }


def diagnose_phone_timeout():
    def read(*args):
        try:
            return adb(*args, timeout=5).decode(errors="replace")
        except DemoError:
            return ""

    # Keep the hierarchy, Android activity dump and logcat in memory only. Emit
    # only fixed labels, whitelisted codes and booleans on the failed pre-OTP path.
    try:
        tree = view()
    except Exception:
        tree = None
    activities = read("shell", "dumpsys", "activity", "activities")
    pid = read("shell", "pidof", APP).strip()
    logs = read("logcat", "-d", "-t", "450", "--pid=" + pid) if re.fullmatch(r"\d+", pid) else ""
    print(json.dumps({"native_phone_timeout": summarize_phone_timeout(tree, activities, logs)}), file=sys.stderr)


CHROME_FIRST_RUN_ACTIVITY = re.compile(
    r"\s*(?:topResumedActivity|mResumedActivity)\s*[:=].*?"
    r"(?<![\w.])com\.android\.chrome/org\.chromium\.chrome\.browser\.firstrun\."
    r"(?:Lightweight)?FirstRunActivity(?=[\s}])"
)


def continue_chrome_first_run(tree, approved):
    if not approved:
        return False
    chrome = "com.android.chrome"
    if not locate(tree, ("Welcome to Chrome",), package=chrome):
        return False
    button = locate(tree, ("Use without an account",), package=chrome)
    if not button:
        return False

    # A web page can copy both labels. Also require Chrome's actual first-run
    # Android activity, in the foreground, before touching the matching control.
    activities = adb("shell", "dumpsys", "activity", "activities", timeout=5).decode(errors="replace")
    if not any(CHROME_FIRST_RUN_ACTIVITY.match(line) for line in activities.splitlines()):
        return False
    tap_at(button)
    return True


def connect_ui():
    global ui
    logging.disable(logging.CRITICAL)
    import uiautomator2
    ui = uiautomator2.connect(SERIAL)
    ui.debug = False
    ui.jsonrpc.setConfigurator({"waitForIdleTimeout": 100})


def authenticate():
    phone = os.environ.pop("XPEED_PLAY_REVIEW_PHONE", "")
    code = os.environ.pop("XPEED_PLAY_REVIEW_CODE", "")
    chrome_first_run_approved = os.environ.pop("XPEED_APPROVE_CHROME_FIRST_RUN", "") == "true"
    # Reserve this runner for the approved +1 North American fictional numbers.
    if not re.fullmatch(r"\+1[2-9]\d{2}55501\d{2}", phone) or not re.fullmatch(r"\d{6}", code):
        raise DemoError("Missing fictional phone-review configuration.")
    # RPC payloads and exception details may contain user inputs. Keep both in memory.
    connect_ui()
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")
    tap("native sign-in phone field", klass="android.widget.EditText", seconds=35)
    set_focused_sign_in_text(phone[2:])
    # Hide the keyboard without navigating out of the sign-in form.
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("Google phone sign-in consent", "I agree to send my phone number to Google for these purposes.")
    adb("logcat", "-c")
    tap("sending a normal phone challenge", "Send code")

    chrome_first_run_completed = False

    def code_field():
        nonlocal chrome_first_run_completed
        tree = view()
        if locate(tree, ("Enter the code",), package=APP):
            return locate(tree, klass="android.widget.EditText", package=APP)
        if chrome_first_run_approved and not chrome_first_run_completed:
            chrome_first_run_completed = continue_chrome_first_run(tree, chrome_first_run_approved)
            if chrome_first_run_completed:
                print("Approved anonymous Chrome first-run completed; waiting for normal Firebase verification.", flush=True)
        return None

    try:
        code_point = wait("native Firebase verification code form", code_field, 150)
    except DemoError:
        diagnose_phone_timeout()
        raise
    tap_at(code_point)
    set_focused_sign_in_text(code)
    del code, phone

    def signed_in():
        # Do not request the UI hierarchy while the code form can still be visible.
        return any(ui(packageName=APP, text=label).exists
                   for label in ("Welcome to Xpeed", "Set up connection", "More", "Home", "Live",
                                 "Connect to the car"))

    wait("normal native sign-in", signed_in, 50)
    # Clear IME/system logs before recording. Never upload logcat or UI dumps.
    adb("logcat", "-c")


def scroll_down():
    adb("shell", "input", "swipe", "25", "1440", "25", "670", "350")


def webview_toggle_is_on(node):
    # WebView can report an ARIA switch as ToggleButton with
    # checkable=false. Read the rendered knob position inside its exact bounds.
    from io import BytesIO
    from PIL import Image
    x0, y0, x1, y1 = map(int, re.findall(r"-?\d+", node.get("bounds", "")))
    with Image.open(BytesIO(adb("exec-out", "screencap", "-p"))) as image:
        if y1 - y0 < 24 or x1 - x0 < 44 or not (0 <= x0 < x1 <= image.width and 0 <= y0 < y1 <= image.height):
            return None
        pixels = image.convert("RGB")
        middle = (y0 + y1) // 2
        left, right = (pixels.getpixel((x0 + (x1 - x0) * quarter // 4, middle)) for quarter in (1, 3))
    # The switch uses the dark background token for the thumb, primary
    # yellow for the on track, and the muted input token for the off track.
    def thumb(pixel):
        return max(pixel) < 30
    if thumb(right) and left[0] > 180 and left[1] > 150 and left[2] < 135:
        return True
    if thumb(left) and 32 < min(right) <= max(right) < 90:
        return False
    return None


def switch_state(tree, label):
    # A Capacitor WebView exposes the accessible name as either text or
    # content-desc. Read the checked state from that same actionable node.
    if tree is None:
        return None
    for node in tree.iter("node"):
        if (node.get("package") != APP or label not in (node.get("text"), node.get("content-desc"))
                or node.get("clickable") != "true"):
            continue
        if point := locate(node, (label,), package=APP):
            if node.get("checkable") == "true" and node.get("checked") in ("true", "false"):
                return point, node.get("checked") == "true"
            if node.get("class") == "android.widget.ToggleButton":
                if (enabled := webview_toggle_is_on(node)) is not None:
                    return point, enabled
    return None


def ensure_switch(label, enabled):
    tree = None
    for attempt in range(8):
        tree = view()
        if state := switch_state(tree, label):
            point, checked = state
            if checked is not enabled:
                tap_at(point)
                wait(label + " switch state", lambda: (current := switch_state(view(), label)) and current[1] is enabled)
            return
        if attempt == 0:
            # Returning Home can preserve a scroll position below the card.
            for _ in range(4):
                adb("shell", "input", "swipe", "25", "530", "25", "1570", "280")
            continue
        scroll_down()
    markers = {
        "trip_card": "Trip recording", "auto_recording_caption": "Auto Recording",
        "connection_action": "Set up connection", "settings_heading": "Settings",
    }
    diagnostic = {
        name: bool(locate(tree, (text,), package=APP)) for name, text in markers.items()
    }
    diagnostic["switch_name_visible"] = bool(locate(tree, (label,), package=APP))
    print(json.dumps({"demo_switch_timeout": diagnostic}), flush=True)
    raise DemoError(f"Could not locate the {label} switch.")


def finish_onboarding():
    # The Real-car path in the wizard unconditionally creates a vehicle. Finish
    # Racing games first, then turn Real on in Settings, preserving the existing car.
    if find("Welcome to Xpeed"):
        tap("welcome onboarding", "Get started")
        wait("onboarding mode choice", lambda: find("What do you want to use Xpeed for?"))
        tap("Racing games onboarding path", "Racing games")
        tap("onboarding mode continuation", "Continue")
        tap("finish onboarding without adding a car", "Go to Virtual")
        wait("Virtual navigation", lambda: find("Overview"))


def open_live():
    finish_onboarding()
    if find("Overview") and not find("Home", "Real"):
        tap("open Virtual mobile navigation", "More")
        tap("open mode settings", "Settings")
        ensure_switch("Real car", True)
        # Settings might be scrolled past the Real | Virtual tabs.
        adb("shell", "input", "swipe", "540", "540", "540", "1570", "450")
        adb("shell", "input", "swipe", "540", "540", "540", "1570", "450")
        tap("switch to Real", "Real")
    elif real := find("Real"):
        tap_at(real)

    if not find("Trip recording"):
        tap("open the Real Home screen", "Home")
    ensure_switch("Record trips automatically", False)
    if setup := find("Set up connection"):
        tap_at(setup)
    elif more := find("More"):
        tap_at(more)
        tap("Live navigation from the mobile menu", "Live")
    else:
        tap("Live navigation", "Live")
    wait("Live page", lambda: find("Connect to the car"))


def trip_service_is_foreground(services):
    # AOSP emits "* ServiceRecord{<hex> u<id> <component> [c:<caller>]}"
    # followed by that service's indented state. Match both component spellings.
    heading = re.compile(r"([ \t]*)\* ServiceRecord\{[0-9a-fA-F]+ u\d+ ([^\s}]+)(?: [^}]*)?\}[ \t]*")
    record_indent = None
    for line in services.splitlines():
        if match := heading.fullmatch(line):
            record_indent = len(match[1]) if match[2] in SERVICE_COMPONENTS else None
        elif record_indent is not None and line.strip():
            indent = len(line) - len(line.lstrip(" \t"))
            if indent <= record_indent:
                record_indent = None
            elif re.fullmatch(r"[ \t]+isForeground=true[ \t]+foregroundId=7001(?:[ \t].*)?", line):
                return True
    return False


def service_running():
    services = adb("shell", "dumpsys", "activity", "services", APP).decode(errors="replace")
    return trip_service_is_foreground(services)


def notification_present():
    # Only the active NotificationRecord, excluding archived history.
    keys = adb("shell", "cmd", "notification", "list").decode(errors="replace")
    return any(re.fullmatch(r"\d+\|" + re.escape(APP) + r"\|7001\|[^|]*\|\d+", row.strip())
               for row in keys.splitlines())


def read_counts(folder):
    try:
        return json.loads((folder / "adapter.json").read_text(encoding="utf8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def stop_capture(recorder):
    # Only the isolated AVD's screenrecord process, with SIGINT so MP4 metadata is finalized.
    adb("shell", 'p="$(pidof screenrecord)"; if [ -n "$p" ]; then kill -INT "$p"; fi', check=False)
    try:
        recorder.wait(timeout=12)
    except subprocess.TimeoutExpired:
        recorder.terminate()
        raise DemoError("The emulator recording did not finalize.") from None


def adapter_startup_reason(log):
    # Emit a fixed classification only. Tracebacks, addresses and environment
    # values must stay in the runner-local file, even on failure.
    with log.open("rb") as stream:
        stream.seek(max(0, log.stat().st_size - 8192))
        tail = stream.read(8192).decode(errors="replace")
    if "gRPC server port not found" in tail:
        return "Netsim did not publish a discoverable gRPC port"
    if "StatusCode.UNAVAILABLE" in tail or "Connection refused" in tail:
        return "Netsim gRPC endpoint was unavailable"
    if "ImportError:" in tail or "ModuleNotFoundError:" in tail:
        return "Bumble or its Android transport could not be imported"
    if "TransportSpecError:" in tail or "TransportInitError:" in tail:
        return "Bumble rejected its Netsim transport configuration"
    if "HCI_StatusError:" in tail:
        return "Netsim refused a Bluetooth controller request"
    if "AttributeError:" in tail or "TypeError:" in tail:
        return "Bumble adapter API initialization failed"
    return "no recognized startup error"


def capture(folder):
    log = folder / "adapter-stderr.log"
    adapter_env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "XDG_RUNTIME_DIR", "LANG", "LD_LIBRARY_PATH",
                                                    "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "USERPROFILE")
                   if key in os.environ}
    with os.fdopen(os.open(log, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stderr:
        adapter = subprocess.Popen(
            [sys.executable, str(Path(__file__).with_name("adapter.py")), str(folder)],
            env=adapter_env, stdout=subprocess.DEVNULL, stderr=stderr,
        )
    recorder = None
    try:
        def advertising():
            if (code := adapter.poll()) is not None:
                raise DemoError(f"Netsim adapter exited before advertising (status {code}): {adapter_startup_reason(log)}.")
            return (folder / "adapter.ready").is_file()

        wait("Netsim GATT advertising", advertising, 15)
        open_live()
        adb("shell", "settings", "put", "system", "show_touches", "1")
        recorder = subprocess.Popen([*ADB, "shell", "screenrecord", "--time-limit", "165", REMOTE_VIDEO],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1)
        tap("Connect action", "Connect to the car")
        deadline = time.monotonic() + 24
        while time.monotonic() < deadline:
            tree = view()
            if find_ble := locate(tree, ("Find Bluetooth LE adapter",)):
                tap_at(find_ble)
                break
            if allowed := locate(tree, resource="permission_allow_button"):
                tap_at(allowed)
            elif enable := locate(tree, ("Allow", "Turn on")):
                tap_at(enable)
            elif locate(tree, BLE_CHOOSER_LABELS, package=APP):
                break
            time.sleep(0.5)
        tap_at(wait("real BLE chooser result", lambda: find(*BLE_CHOOSER_LABELS, package=APP), 23))

        # Give Android's notification-permission dialog a chance to settle.
        deadline = time.monotonic() + 19
        while time.monotonic() < deadline:
            if allowed := find(resource="permission_allow_button"):
                tap_at(allowed)
            if service_running() and notification_present():
                break
            time.sleep(0.4)
        else:
            raise DemoError("Real connected-device foreground service and ongoing notification were not observed.")

        wait("adapter connected with ignition off", lambda: find(
            "Adapter connected — waiting for the car", "Waiting for the car"))
        time.sleep(2)
        (folder / "ignition-on").touch()

        def receiving_obd():
            state = read_counts(folder)
            return state.get("stationary_rpm_reads", 0) >= 2 and state.get("stationary_speed_reads", 0) >= 2

        wait("continuous OBD polling over the BLE stack", receiving_obd, 28)
        wait("live panel after OBD polling", lambda: find("Start trip", package=APP))
        time.sleep(2)
        time_before = read_counts(folder).get("stationary_rpm_reads", 0)
        adb("shell", "input", "keyevent", "KEYCODE_HOME")
        adb("shell", "cmd", "statusbar", "expand-notifications")
        # Distinguish the real notification from words within the app WebView.
        wait("Xpeed ongoing notification visible in Android's shade", lambda: find(
            "Car connected", "Waiting for the car to start", "Open Xpeed", package="com.android.systemui"))
        wait("background BLE polling", lambda: read_counts(folder).get("stationary_rpm_reads", 0) > time_before, 12)
        if not (service_running() and notification_present()):
            raise DemoError("Xpeed service did not remain active in the background.")
        time.sleep(2)
        shade = find("Open Xpeed", "Car connected", "Waiting for the car to start", package="com.android.systemui")
        if not shade:
            raise DemoError("The tap action in Xpeed's ongoing notification is unavailable.")
        tap_at(shade)

        for _ in range(12):
            if disconnect := find("Disconnect", klass="android.widget.Button", package=APP):
                tap_at(disconnect)
                break
            scroll_down()
        else:
            raise DemoError("The Live panel's Disconnect button is not visible.")
        wait("confirmation dialog", lambda: find("Disconnect the adapter?"))
        tap("confirm disconnect", "Disconnect")
        wait("closed GATT session and removed ongoing notification",
             lambda: read_counts(folder).get("gatt_link_open") is False
             and not service_running() and not notification_present())
        wait("returned to the idle Live screen", lambda: find("Connect to the car"))
        adb("shell", "cmd", "statusbar", "expand-notifications")
        time.sleep(3)
        if notification_present() or service_running():
            raise DemoError("Xpeed service or notification returned after disconnect.")
        if recorder.poll() is not None:
            raise DemoError("The emulator timed out before all video steps were verified.")

        stop_capture(recorder)
        recorder = None
        source = folder / "raw.mp4"
        adb("pull", REMOTE_VIDEO, str(source), timeout=30)
        return source, {
            "label": LABEL,
            "commit": os.environ.get("GITHUB_SHA"),
            "physical_obd_hardware": False,
            "native_phone_sign_in": True,
            "real_ble_picker_and_gatt_transfer": True,
            "ignition_wait_to_live": True,
            "foreground_service_and_notification_while_app_backgrounded": True,
            "telemetry_continued_while_app_backgrounded": True,
            "disconnect_confirmed_and_service_notification_removed": True,
            "simulated_vehicle_stationary": True,
            "fixture_counts": read_counts(folder),
        }
    finally:
        if recorder:
            stop_capture(recorder)
        adapter.terminate()
        try:
            adapter.wait(timeout=5)
        except subprocess.TimeoutExpired:
            adapter.kill()
        adb("shell", "rm", "-f", REMOTE_VIDEO, check=False)


def main():
    if sys.argv[1:] == ["--sign-in"]:
        authenticate()
        print("Native reviewer sign-in completed.", flush=True)
        return
    if sys.argv[1:] != ["--capture"] or any(
        name in os.environ for name in ("XPEED_PLAY_REVIEW_CODE", "XPEED_PLAY_REVIEW_PHONE")
    ):
        raise DemoError("Specify --sign-in or run --capture without sign-in inputs.")
    connect_ui()
    root = Path(os.environ["RUNNER_TEMP"])
    working = root / "xpeed-play-demo-private"
    working.mkdir()
    evidence = root / "xpeed-play-demo-evidence"
    evidence.mkdir()
    source, assertions = capture(working)
    label = working / "label.txt"
    label.write_text(LABEL, encoding="utf8")
    video = evidence / "xpeed-connected-device-demo.mp4"
    filtergraph = ("pad=iw:ih+64:0:0:color=0x15171a,"
                   f"drawtext=font='DejaVu Sans':textfile={label}:fontcolor=white:"
                   "fontsize=31:x=(w-text_w)/2:y=h-47")
    run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(source), "-vf", filtergraph,
         "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(video)], timeout=120)
    if video.stat().st_size < 100_000:
        raise DemoError("The verified video is unexpectedly small.")
    (evidence / "assertions.json").write_text(json.dumps(assertions, indent=2) + "\n", encoding="utf8")
    print("Verified connected-device foreground service demo.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DemoError as error:
        print(f"Demo stopped: {error}", file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Tracebacks can contain test inputs. Fail closed and keep logs private.
        print("Demo stopped unexpectedly. No capture will be published.", file=sys.stderr)
        sys.exit(1)
