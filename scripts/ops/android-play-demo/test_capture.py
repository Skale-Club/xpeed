import os
import sys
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
    def test_existing_car_onboarding_uses_settings_instead_of_car_questions(self):
        visible = iter([(1, 1), (1, 1), None, (1, 1), (1, 1)])
        with (
            patch.object(capture, "find", side_effect=lambda *labels: None if labels == ("I accept the Terms of Use",) else next(visible)),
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

    def test_terms_gate_stops_without_accepting(self):
        with patch.object(capture, "find", return_value=(1, 1)), patch.object(capture, "tap") as tap:
            with self.assertRaisesRegex(capture.DemoError, "Prepare current terms acceptance"):
                capture.open_live()
        tap.assert_not_called()
