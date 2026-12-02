import json
import os
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import store_shots
from store_shots import LANGUAGES, locate_combined, translations


class StoreShotTests(unittest.TestCase):
    def test_bottom_navigation_excludes_overview_metric_with_same_label(self):
        tree = ET.fromstring("""
            <hierarchy>
              <node package="club.skale.xpeed" text="Sessions" clickable="true" bounds="[42,1100][400,1280]"/>
              <node package="club.skale.xpeed" content-desc="Sessions" clickable="true" bounds="[267,1690][543,1859]"/>
              <node package="club.skale.xpeed" text="Sessions" clickable="false" bounds="[341,1790][469,1827]"/>
            </hierarchy>
        """)
        self.assertEqual(store_shots.bottom_navigation(tree, "Sessions"), (405, 1774))

    def test_receipt_distinguishes_native_screenshots_from_current_build_fgs_evidence(self):
        for verified_commit in (None, "older-build", "current-build"):
            with (
                self.subTest(verified_commit=verified_commit),
                TemporaryDirectory() as folder,
                patch.dict(os.environ, {"RUNNER_TEMP": folder, "GITHUB_SHA": "current-build"}, clear=True),
                patch.object(store_shots.capture, "connect_ui"),
                patch.object(store_shots.capture, "adb"),
                patch.object(store_shots.capture, "finish_onboarding"),
                patch.object(store_shots, "change_language"),
                patch.object(store_shots, "trip_shot", return_value={"type": "trip"}),
                patch.object(store_shots, "session_shot", return_value={"type": "session"}),
            ):
                root = Path(folder)
                if verified_commit is not None:
                    evidence = root / "xpeed-play-demo-evidence"
                    evidence.mkdir()
                    (evidence / "assertions.json").write_text(json.dumps({
                        "commit": verified_commit,
                        "disconnect_confirmed_and_service_notification_removed": True,
                    }), encoding="utf8")
                store_shots.main()
                receipt = json.loads((root / "xpeed-play-store-screenshots" / "receipt.json").read_text())
                self.assertEqual(receipt["foreground_service_verified"], verified_commit == "current-build")
                self.assertEqual(len(receipt["images"]), 6)

    def test_selects_the_narrow_matching_review_session_row(self):
        tree = ET.fromstring("""
            <hierarchy><node package="club.skale.xpeed" bounds="[0,0][1080,1920]">
                <node package="club.skale.xpeed" text="Laguna Seca" bounds="[8,8][404,108]"/>
                <node package="club.skale.xpeed" bounds="[8,130][804,280]">
                    <node package="club.skale.xpeed" text="Laguna Seca" bounds="[8,130][404,200]"/>
                    <node package="club.skale.xpeed" text="Hyundai Copa HB20" bounds="[8,210][404,280]"/>
                </node>
            </node></hierarchy>
        """)
        self.assertEqual(locate_combined(tree, "Laguna Seca", "Hyundai Copa HB20"), (406, 205))
        self.assertIsNone(locate_combined(tree, "Laguna Seca", "Unrecognized vehicle"))

    def test_large_session_card_must_clear_the_fixed_bottom_navigation(self):
        row = ('<hierarchy><node package="club.skale.xpeed" '
               'content-desc="Laguna Seca Hyundai Copa HB20" bounds="{}"/></hierarchy>')
        self.assertEqual(locate_combined(ET.fromstring(row.format("[42,842][1042,1438]")),
                                         "Laguna Seca", "Hyundai Copa HB20"), (542, 1140))
        self.assertIsNone(locate_combined(ET.fromstring(row.format("[42,1240][1042,1836]")),
                                          "Laguna Seca", "Hyundai Copa HB20"))

    def test_every_locale_uses_production_navigation_and_trip_labels(self):
        for locale in LANGUAGES:
            with self.subTest(locale=locale):
                text = translations(locale)
                for key in ("nav.more", "nav.settings", "nav.history", "modes.nav.sessions",
                            "modes.session.title", "trip.partOfDay.afternoon", "tripDetail.duration"):
                    self.assertTrue(text(key))
