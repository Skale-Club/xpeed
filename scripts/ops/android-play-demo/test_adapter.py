import unittest

from adapter import Elm327, chunks


class ElmTests(unittest.TestCase):
    def test_stationary_telemetry_starts_only_after_ignition(self):
        elm = Elm327()
        self.assertEqual(elm.reply("ATRV"), "12.4V")
        self.assertIn("UNABLE TO CONNECT", elm.reply("0100"))
        elm.ignition = True
        self.assertEqual(elm.reply("ATRV"), "14.1V")
        self.assertEqual(elm.reply("0100"), "410008180000")
        self.assertRegex(elm.reply("010C0D"), r"^410C[0-9A-F]{4}0D00$")
        self.assertEqual((elm.rpm_reads, elm.speed_reads), (1, 1))

    def test_serial_framing_and_engine_header(self):
        elm = Elm327()
        elm.ignition = True
        elm.reply("ATSH7E2")
        self.assertEqual(elm.reply("010C"), "NO DATA")
        elm.reply("ATSH7E0")
        response = elm.reply("01050C0D050C0D")
        self.assertTrue(all(len(packet) <= 20 for packet in chunks(response)))
        self.assertEqual(b"".join(chunks(response)).decode(), response + "\r\r>")
        # An unknown car must not trigger a demo VIN save in the real backend.
        self.assertEqual(elm.reply("0902"), "NO DATA")
