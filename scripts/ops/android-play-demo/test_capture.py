import json
import os
import sys
import xml.etree.ElementTree as ET
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

import capture


class SignInTests(unittest.TestCase):
    def test_verification_code_reaches_only_the_focused_ui_rpc(self):
        fake_code = "123456"
        fake_device = Mock()
        fake_device.return_value.set_text.return_value = True
        fake_library = Mock()

        def connect(serial):
            self.assertEqual(serial, "emulator-5554")
            self.assertNotIn("XPEED_PLAY_REVIEW_CODE", os.environ)
            return fake_device

        fake_library.connect.side_effect = connect
        with (
            patch.dict(os.environ, {"XPEED_PLAY_REVIEW_PHONE": "+12025550199", "XPEED_PLAY_REVIEW_CODE": fake_code}),
            patch.dict(sys.modules, {"uiautomator2": fake_library}),
            patch.object(capture, "ui", None),
            patch.object(capture, "adb") as adb,
            patch.object(capture, "tap"),
            patch.object(capture, "tap_at"),
            patch.object(capture, "wait", side_effect=lambda label, condition, seconds: condition()),
            patch.object(capture, "view", return_value=None) as view,
            patch.object(capture, "locate", return_value=(50, 25)),
            patch.object(capture.logging, "disable") as quiet,
        ):
            capture.authenticate()

        text_edits = fake_device.return_value.set_text.call_args_list
        self.assertEqual(text_edits, [call("2025550199", timeout=5), call(fake_code, timeout=5)])
        self.assertEqual(fake_device.debug, False)
        quiet.assert_called_once_with(capture.logging.CRITICAL)
        self.assertNotIn(fake_code, repr(adb.call_args_list))
        self.assertEqual(view.call_count, 1)
        self.assertEqual(adb.call_args_list[-1], call("logcat", "-c"))

    def test_rpc_error_cannot_propagate_credential_in_its_message(self):
        fake_device = Mock()
        fake_device.return_value.set_text.side_effect = RuntimeError("unsafe RPC request contents")
        with patch.object(capture, "ui", fake_device):
            with self.assertRaisesRegex(capture.DemoError, "^Native sign-in input could not be set.$") as error:
                capture.set_focused_sign_in_text("123456")
        self.assertTrue(error.exception.__suppress_context__)

class NavigationTests(unittest.TestCase):
    def test_webview_toggle_uses_rendered_thumb_if_checked_state_is_unavailable(self):
        tree = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" class="android.widget.ToggleButton"
                    text="Record trips automatically" clickable="true" checkable="false"
                    checked="false" bounds="[100,100][218,166]"/>
            </hierarchy>
        """)
        for visual_state in (True, False, None):
            with self.subTest(state=visual_state), patch.object(
                capture, "webview_toggle_is_on", return_value=visual_state
            ):
                expected = None if visual_state is None else ((159, 133), visual_state)
                self.assertEqual(capture.switch_state(tree, "Record trips automatically"), expected)

    def test_exact_native_ble_picker_supports_mac_prefixed_adapter_label(self):
        tree = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" text="[F2:00:00:00:00:00] Simulated ELM327"
                    bounds="[0,0][100,100]"/>
              <node package="club.skale.xpeed" text="[F2:01:02:03:04:05] Simulated ELM327"
                    bounds="[100,100][200,200]"/>
            </hierarchy>
        """)
        self.assertEqual(capture.locate(tree, capture.BLE_CHOOSER_LABELS, package=capture.APP), (150, 150))

    def test_webview_trip_switch_accepts_both_accessibility_name_fields_and_checks_after_tap(self):
        for field in ("text", "content-desc"):
            def tree(checked):
                return ET.fromstring(f"""
                    <hierarchy>
                      <node package="club.skale.xpeed" class="android.widget.TextView"
                            text="Auto Recording" bounds="[0,0][100,100]"/>
                      <node package="club.skale.xpeed" class="android.widget.Switch"
                            {field}="Record trips automatically" clickable="true" checkable="true"
                            checked="{checked}" bounds="[100,0][200,100]"/>
                    </hierarchy>
                """)

            with (
                self.subTest(field=field),
                patch.object(capture, "view", side_effect=[tree("true"), tree("false"), tree("false")]),
                patch.object(capture, "tap_at") as tap,
                patch.object(capture, "scroll_down") as scroll,
            ):
                capture.ensure_switch("Record trips automatically", False)
                capture.ensure_switch("Record trips automatically", False)
                tap.assert_called_once_with((150, 50))
                scroll.assert_not_called()

    def test_visible_caption_and_other_app_switch_are_not_recording_controls(self):
        tree = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" text="Auto Recording" bounds="[0,0][100,100]"/>
              <node package="com.example" checkable="true" clickable="true" checked="true"
                    text="Record trips automatically" bounds="[100,0][200,100]"/>
            </hierarchy>
        """)
        self.assertIsNone(capture.switch_state(tree, "Record trips automatically"))

    def test_existing_car_onboarding_uses_settings_instead_of_car_questions(self):
        visible = iter([(1, 1), (1, 1), None, (1, 1), (1, 1)])
        with (
            patch.object(capture, "find", side_effect=lambda *labels: next(visible)),
            patch.object(capture, "wait"),
            patch.object(capture, "tap") as tap,
            patch.object(capture, "tap_at"),
            patch.object(capture, "ensure_switch") as toggle,
            patch.object(capture, "adb"),
        ):
            capture.open_live()
        targets = [record.args[1] for record in tap.call_args_list]
        self.assertEqual(targets, ["Get started", "Racing games", "Continue", "Go to Virtual", "More", "Settings", "Real"])
        self.assertEqual(toggle.call_args_list, [call("Real car", True), call("Record trips automatically", False)])

    def test_terms_banner_does_not_stop_navigation_or_trigger_acceptance(self):
        visible = {"Trip recording": (10, 10), "Set up connection": (20, 30), "I accept the Terms of Use": (50, 50)}
        with (
            patch.object(capture, "find", side_effect=lambda *labels: visible.get(labels[0])) as find,
            patch.object(capture, "ensure_switch") as toggle,
            patch.object(capture, "wait"),
            patch.object(capture, "tap_at") as tap_at,
            patch.object(capture, "tap") as tap,
        ):
            capture.open_live()
        self.assertNotIn(call("I accept the Terms of Use"), find.call_args_list)
        tap.assert_not_called()
        tap_at.assert_called_once_with((20, 30))
        toggle.assert_called_once_with("Record trips automatically", False)

class ForegroundServiceTests(unittest.TestCase):
    def test_android_short_and_full_component_labels(self):
        for component in ("club.skale.xpeed/.TripService", "club.skale.xpeed/club.skale.xpeed.TripService"):
            with self.subTest(component=component):
                output = (f"  * ServiceRecord{{9f8a0 u0 {component} c:club.skale.xpeed}}\n"
                          "    startForegroundCount=1\n"
                          "    isForeground=true foregroundId=7001 types=0x00000010 foregroundNoti=Notification(...)\n")
                self.assertTrue(capture.trip_service_is_foreground(output))

    def test_rejects_foreground_flags_from_another_service_or_section(self):
        output = ("  * ServiceRecord{9f8a0 u0 club.skale.xpeed/.TripService}\n"
                  "    startForegroundCount=0\n"
                  "  * ServiceRecord{631a u0 club.skale.xpeed/.AnotherService}\n"
                  "    isForeground=true foregroundId=7001 types=0x00000010\n")
        self.assertFalse(capture.trip_service_is_foreground(output))
        self.assertFalse(capture.trip_service_is_foreground(output.replace(".TripService}", ".TripServiceBackup}")))
        self.assertFalse(capture.trip_service_is_foreground(output.replace("club.skale.xpeed/.AnotherService", "other.app/.TripService")))
        self.assertFalse(capture.trip_service_is_foreground(output.replace("  * ServiceRecord{631a u0 club.skale.xpeed/.AnotherService}", "  Connection bindings to services:")))
        self.assertFalse(capture.trip_service_is_foreground(output.replace(".AnotherService}", ".TripService}").replace("foregroundId=7001", "foregroundId=70010")))

class AdapterStartupTests(unittest.TestCase):
    def test_diagnostic_keeps_raw_trace_and_values_out_of_output(self):
        with TemporaryDirectory() as temp:
            log = Path(temp) / "adapter-stderr.log"
            log.write_text("Traceback: private example value 123456\nTransportInitError: gRPC server port not found\n", encoding="utf8")
            reason = capture.adapter_startup_reason(log)
            self.assertEqual(reason, "Netsim did not publish a discoverable gRPC port")
            self.assertNotIn("123456", reason)

    def test_adapter_early_exit_uses_private_stderr_and_no_review_environment(self):
        runner = Mock()
        runner.poll.return_value = 3
        with (
            TemporaryDirectory() as temp,
            patch.dict(os.environ, {
                "XPEED_PLAY_REVIEW_CODE": "123456", "XPEED_PLAY_REVIEW_PHONE": "+12025550199",
                "LD_LIBRARY_PATH": "/opt/hostedtoolcache/Python/3.12/x64/lib",
            }),
            patch.object(capture.subprocess, "Popen", return_value=runner) as spawn,
            patch.object(capture, "adb"),
        ):
            folder = Path(temp)
            with self.assertRaisesRegex(capture.DemoError, "exited before advertising"):
                capture.capture(folder)
            self.assertEqual(list(folder.iterdir()), [folder / "adapter-stderr.log"])
            self.assertNotIn("XPEED_PLAY_REVIEW_CODE", spawn.call_args.kwargs["env"])
            self.assertNotIn("XPEED_PLAY_REVIEW_PHONE", spawn.call_args.kwargs["env"])
            self.assertEqual(spawn.call_args.kwargs["env"]["LD_LIBRARY_PATH"], os.environ["LD_LIBRARY_PATH"])

class PhoneDiagnosticTests(unittest.TestCase):
    def test_captcha_footer_is_distinct_from_an_interactive_challenge(self):
        footer = ET.fromstring('<hierarchy><node package="com.android.chrome" text="Protected by reCAPTCHA"/></hierarchy>')
        self.assertEqual(capture.chrome_screen_markers(footer), ["captcha"])
        challenge = ET.fromstring('''<hierarchy>
            <node package="com.android.chrome" text="I'm not a robot"/>
            <node package="com.android.chrome" text="Select all images with traffic lights"/>
            <node package="com.android.chrome" text="Verify"/>
            <node package="other.app" text="Try again"/>
            <node package="com.android.chrome" text="123456 private-token"/>
        </hierarchy>''')
        markers = capture.chrome_screen_markers(challenge)
        self.assertIn("captcha_checkbox_prompt", markers)
        self.assertIn("captcha_image_prompt", markers)
        self.assertIn("captcha_verify_action", markers)
        self.assertNotIn("captcha_try_again", markers)
        self.assertNotIn("123456", str(markers))

    def test_timeout_emits_only_known_categories_and_flags(self):
        fixture = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" text="Enter the code" bounds="[0,0][100,100]"/>
              <node package="club.skale.xpeed" text="Wait 42s before asking for another code." bounds="[0,100][100,200]"/>
              <node package="club.skale.xpeed" text="123456 +12025550199 https://example.test/secret" bounds="[0,200][100,300]"/>
              <node package="com.android.chrome" text="Welcome to Chrome. By continuing you accept the Terms of Service. https://example.test/secret"/>
              <node package="com.android.chrome" content-desc="Use without an account"/>
              <node package="club.skale.xpeed" text="Missing initial state"/>
            </hierarchy>
        """)
        activities = "topResumedActivity=ActivityRecord{42 u0 com.android.chrome/.CustomTabActivity secret}"
        logs = "FirebaseAuth: ERROR_MISSING_CLIENT_IDENTIFIER 123456 +12025550199 https://example.test/auth?token=private"
        responses = [activities.encode(), b"1234", logs.encode()]
        output = StringIO()
        with (
            patch.object(capture, "view", return_value=fixture),
            patch.object(capture, "adb", side_effect=responses),
            patch.object(capture.sys, "stderr", output),
        ):
            capture.diagnose_phone_timeout()
        payload = output.getvalue()
        self.assertEqual(json.loads(payload)["native_phone_timeout"], {
            "code_form_label": True, "code_form_edit_text": False, "phone_error_labels": ["wait"],
            "chrome_foreground": True, "firebase_recaptcha_foreground": False,
            "chrome_screen_markers": ["welcome_to_chrome", "use_without_account", "terms", "by_continuing"],
            "firebase_codes": ["ERROR_MISSING_CLIENT_IDENTIFIER"],
        })
        for value in ("123456", "+12025550199", "https://", "private", "secret", "42s"):
            self.assertNotIn(value, payload)

    def test_nonforeground_captcha_and_code_entry_shape_are_distinct(self):
        fixture = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" text="Enter the code" bounds="[0,0][100,100]"/>
              <node package="club.skale.xpeed" class="android.widget.EditText" bounds="[0,100][100,200]"/>
            </hierarchy>
        """)
        captcha = "club.skale.xpeed/com.google.firebase.auth.internal.RecaptchaActivity"
        self.assertFalse(capture.summarize_phone_timeout(fixture, "history: " + captcha, "")["firebase_recaptcha_foreground"])
        result = capture.summarize_phone_timeout(fixture, "mResumedActivity: ActivityRecord{42 u0 " + captcha + "}", "")
        self.assertTrue(result["firebase_recaptcha_foreground"])
        self.assertTrue(result["code_form_edit_text"])

class ChromeFirstRunTests(unittest.TestCase):
    FIRST_RUN = (
        "topResumedActivity=ActivityRecord{42 u0 "
        "com.android.chrome/org.chromium.chrome.browser.firstrun.FirstRunActivity}"
    )

    @staticmethod
    def tree(button="Use without an account", package="com.android.chrome"):
        return ET.fromstring(
            f'<hierarchy><node package="{package}" text="Welcome to Chrome" bounds="[0,0][100,100]"/>'
            f'<node package="{package}" text="{button}" bounds="[0,100][100,200]"/></hierarchy>'
        )

    def test_dispatch_approval_and_native_first_run_activity_are_required(self):
        with (
            patch.object(capture, "adb", return_value=self.FIRST_RUN.encode()) as adb,
            patch.object(capture, "tap_at") as tap,
        ):
            self.assertFalse(capture.continue_chrome_first_run(self.tree(), False))
            self.assertFalse(capture.continue_chrome_first_run(self.tree("Continue"), True))
            self.assertFalse(capture.continue_chrome_first_run(self.tree(package="other.browser"), True))
            adb.assert_not_called()
            tap.assert_not_called()

            adb.return_value = self.FIRST_RUN.replace("firstrun.FirstRunActivity", "customtabs.CustomTabActivity").encode()
            self.assertFalse(capture.continue_chrome_first_run(self.tree(), True))
            adb.return_value = self.FIRST_RUN.replace("topResumedActivity=", "history=").encode()
            self.assertFalse(capture.continue_chrome_first_run(self.tree(), True))
            tap.assert_not_called()

            adb.return_value = self.FIRST_RUN.encode()
            self.assertTrue(capture.continue_chrome_first_run(self.tree(), True))
            tap.assert_called_once_with((50, 150))

    def test_code_form_wait_can_continue_chrome_only_once(self):
        chrome = self.tree()
        code = ET.fromstring(
            '<hierarchy><node package="club.skale.xpeed" text="Enter the code" bounds="[0,0][100,100]"/>'
            '<node package="club.skale.xpeed" class="android.widget.EditText" bounds="[0,100][100,200]"/></hierarchy>'
        )
        fake_device = Mock()
        fake_device.return_value.set_text.return_value = True
        fake_library = Mock()
        fake_library.connect.return_value = fake_device

        def poll(stage, condition, seconds):
            if stage == "native Firebase verification code form":
                self.assertIsNone(condition())
                self.assertIsNone(condition())
            return condition()

        with (
            patch.dict(os.environ, {
                "XPEED_PLAY_REVIEW_PHONE": "+12025550199", "XPEED_PLAY_REVIEW_CODE": "123456",
                "XPEED_APPROVE_CHROME_FIRST_RUN": "true",
            }),
            patch.dict(sys.modules, {"uiautomator2": fake_library}),
            patch.object(capture, "ui", None),
            patch.object(capture, "adb", return_value=self.FIRST_RUN.encode()),
            patch.object(capture, "tap"),
            patch.object(capture, "tap_at") as tap_at,
            patch.object(capture, "wait", side_effect=poll),
            patch.object(capture, "view", side_effect=[chrome, chrome, code]),
            patch.object(capture.logging, "disable"),
            patch.object(capture, "continue_chrome_first_run", wraps=capture.continue_chrome_first_run) as first_run,
        ):
            capture.authenticate()

        first_run.assert_called_once_with(chrome, True)
        self.assertEqual(tap_at.call_count, 2)  # one Chrome button, then Xpeed's code field
