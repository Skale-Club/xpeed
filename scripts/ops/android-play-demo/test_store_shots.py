import unittest
import xml.etree.ElementTree as ET

from store_shots import LANGUAGES, locate_combined, translations


class StoreShotTests(unittest.TestCase):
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

    def test_every_locale_uses_production_navigation_and_trip_labels(self):
        for locale in LANGUAGES:
            with self.subTest(locale=locale):
                text = translations(locale)
                for key in ("nav.more", "nav.settings", "nav.history", "modes.nav.sessions",
                            "modes.session.title", "trip.partOfDay.afternoon", "tripDetail.duration"):
                    self.assertTrue(text(key))
