"""Capture verified demo records from the normal signed-in release APK UI."""
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import time
from pathlib import Path

import capture

LOCALES = Path("src/locales")
LANGUAGES = {"en": "English", "pt-BR": "Português", "es-ES": "Español"}
TRACK = "Laguna Seca"
RACE_CAR = "Hyundai Copa HB20"
GAME = "Assetto Corsa"
BEST_LAP = "1:14.193"
SIZE = (1080, 1920)
TRIP_DURATION = "34 min"


def translations(locale):
    data = json.loads((LOCALES / (locale + ".json")).read_text(encoding="utf8"))

    def text(key):
        value = data
        for part in key.split("."):
            value = value[part]
        return value

    return text


def locate_combined(tree, *parts):
    if tree is None:
        return None
    for node in reversed(list(tree.iter("node"))):
        if node.get("package") != capture.APP or node.get("enabled") == "false":
            continue
        text = " ".join(value for child in node.iter("node")
                        for value in (child.get("text", ""), child.get("content-desc", "")) if value)
        if not all(part.casefold() in text.casefold() for part in parts):
            continue
        bounds = [int(part) for part in re.findall(r"\d+", node.get("bounds", ""))]
        if (len(bounds) == 4 and bounds[2] > bounds[0] and 0 < bounds[3] - bounds[1] < 720
                and bounds[3] <= SIZE[1] * 0.85):
            return ((bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2)
    return None


def has_labels(tree, *labels):
    return all(capture.locate(tree, (label,), package=capture.APP) for label in labels)


def bottom_navigation(tree, label):
    if tree is None:
        return None
    targets = []
    for node in tree.iter("node"):
        if node.get("package") != capture.APP or node.get("clickable") != "true":
            continue
        if label not in (node.get("text"), node.get("content-desc")):
            continue
        if (point := capture.locate(node, (label,), package=capture.APP)) and point[1] > SIZE[1] * 0.85:
            targets.append(point)
    return targets[0] if len(targets) == 1 else None


def tap_navigation(stage, label):
    capture.tap_at(capture.wait(stage, lambda: bottom_navigation(capture.view(), label)))


def capture_png(folder, name):
    data = capture.adb("exec-out", "screencap", "-p")
    if data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" or len(data) < 10_000:
        raise capture.DemoError("ADB did not produce a complete PNG.")
    if struct.unpack(">II", data[16:24]) != SIZE or not data.endswith(b"IEND\xaeB\x60\x82"):
        raise capture.DemoError("The PNG size or trailer was unexpected.")
    path = folder / (name + ".png")
    path.write_bytes(data)
    return {"file": path.name, "sha256": hashlib.sha256(data).hexdigest(), "width": SIZE[0], "height": SIZE[1]}


def open_settings(text):
    tap_navigation("mobile menu", text("nav.more"))
    capture.tap("Settings navigation", text("nav.settings"))


def change_language(current, new):
    if current == new:
        return
    text = translations(current)
    open_settings(text)
    for _ in range(3):
        capture.adb("shell", "input", "swipe", "25", "530", "25", "1570", "280")
    capture.tap_at(capture.wait("language selector", lambda: capture.find(resource="set-lang", klass="android.widget.Spinner")
                                or capture.find(LANGUAGES[current], klass="android.widget.Spinner")))
    capture.tap("new language", LANGUAGES[new])
    for _ in range(5):
        if (save := capture.find(text("common.save"), klass="android.widget.Button", package=capture.APP)) and save[1] < SIZE[1] * 0.85:
            capture.tap_at(save)
            break
        capture.scroll_down()
    else:
        raise capture.DemoError("The Settings language Save button is not visible.")
    target = translations(new)
    for _ in range(3):
        capture.adb("shell", "input", "swipe", "25", "530", "25", "1570", "280")
    capture.wait("translated Settings language field",
                 lambda: capture.find(target("settings.prefs.language")))


def move_to_mode(text, mode):
    desired = text("modes." + mode)
    for _ in range(4):
        if tab := capture.find(desired):
            capture.tap_at(tab)
            return
        capture.adb("shell", "input", "swipe", "25", "530", "25", "1570", "280")
    # A user who selected only one mode has no mode tab. Settings can enable
    # the other mode locally while preserving their signed-in sample records.
    current_section = "nav.history" if mode == "real" else "modes.nav.sessions"
    if bottom_navigation(capture.view(), text(current_section)):
        return
    open_settings(text)
    capture.wait("Settings screen", lambda: capture.find(text("nav.settings"), klass="android.widget.TextView"))
    if tab := capture.find(desired):
        capture.tap_at(tab)
        return
    label = "modes.settings.realTitle" if mode == "real" else "modes.settings.virtualTitle"
    capture.ensure_switch(text(label), True)
    for _ in range(4):
        if tab := capture.find(desired):
            capture.tap_at(tab)
            return
        capture.adb("shell", "input", "swipe", "540", "540", "540", "1570", "450")
    raise capture.DemoError("The enabled mode's navigation tab is not visible.")


def trip_shot(text, folder, locale):
    move_to_mode(text, "real")
    tap_navigation("Trips navigation", text("nav.history"))
    parts = [text("trip.partOfDay." + period) for period in ("morning", "afternoon", "evening", "night")]

    def expected_trip():
        tree = capture.view()
        if not has_labels(tree, text("history.title")):
            return None
        return next((point for title in parts if (point := locate_combined(tree, title, TRIP_DURATION))), None)

    capture.tap_at(capture.wait("review fixture's 34-minute trip", expected_trip))

    def details():
        tree = capture.view()
        return has_labels(tree, text("tripDetail.duration"), TRIP_DURATION) and any(has_labels(tree, title) for title in parts)

    capture.wait("review vehicle trip detail and localized duration", details)
    time.sleep(0.7)
    return capture_png(folder, locale + "-real-trip")


def session_shot(text, folder, locale):
    move_to_mode(text, "virtual")
    tap_navigation("Sessions navigation", text("modes.nav.sessions"))
    for _ in range(6):
        if session := locate_combined(capture.view(), TRACK, RACE_CAR):
            capture.tap_at(session)
            break
        capture.scroll_down()
    else:
        raise capture.DemoError("The Laguna Seca review session is not visible above the mobile navigation.")
    for _ in range(2):
        capture.adb("shell", "input", "swipe", "25", "530", "25", "1570", "280")
    capture.wait("review simulator fixture and localized session details",
                 lambda: has_labels(capture.view(), text("modes.session.title"), TRACK, RACE_CAR, GAME))
    for _ in range(3):
        if has_labels(capture.view(), BEST_LAP):
            break
        capture.scroll_down()
    else:
        raise capture.DemoError("The review session's best lap is not visible.")
    time.sleep(0.7)
    return capture_png(folder, locale + "-virtual-session")


def main():
    if any(os.environ.get(key) for key in ("XPEED_PLAY_REVIEW_CODE", "XPEED_PLAY_REVIEW_PHONE")):
        raise capture.DemoError("The screenshot step must run without sign-in inputs.")
    capture.connect_ui()
    capture.adb("shell", "cmd", "statusbar", "collapse")
    # Remove the emulator touch indicator used to explain actions in the video.
    capture.adb("shell", "settings", "put", "system", "show_touches", "0")
    root = Path(os.environ["RUNNER_TEMP"])
    evidence = root / "xpeed-play-demo-evidence" / "assertions.json"
    verified = json.loads(evidence.read_text(encoding="utf8")) if evidence.is_file() else {}
    fgs_verified = (verified.get("commit") == os.environ.get("GITHUB_SHA")
                    and verified.get("disconnect_confirmed_and_service_notification_removed") is True)
    capture.adb("shell", "am", "start", "-W", "-n", f"{capture.APP}/.MainActivity")
    capture.finish_onboarding()
    destination = root / "xpeed-play-store-screenshots"
    with tempfile.TemporaryDirectory(prefix="xpeed-store-", dir=root) as staging:
        folder = Path(staging) / "screenshots"
        folder.mkdir()
        images = []
        current = "en"
        for locale in LANGUAGES:
            change_language(current, locale)
            text = translations(locale)
            images.extend([trip_shot(text, folder, locale), session_shot(text, folder, locale)])
            current = locale
        receipt = {
            "origin": "Xpeed release APK running on the Android API 35 emulator",
            "data": "private fictional review fixtures in the normal signed-in UI",
            "commit": os.environ.get("GITHUB_SHA"),
            "foreground_service_verified": fgs_verified,
            "images": images,
        }
        (folder / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
        folder.rename(destination)
    print("Verified six localized screenshots from the Android release APK.")


if __name__ == "__main__":
    try:
        main()
    except capture.DemoError as error:
        print(f"Screenshot capture stopped: {error}", file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Screenshot capture stopped unexpectedly. No screenshot artifact will be published.", file=sys.stderr)
        sys.exit(1)
