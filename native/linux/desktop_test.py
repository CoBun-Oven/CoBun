import unittest
from desktop import (
    WARM_CANVAS,
    WARM_HEX,
    canvas_css,
    destination,
    parse_desktop_mode_theme,
    prefers_dark_from_settings,
    resolve_desktop_theme,
    workspace_origin,
)


class TestHandoff(unittest.TestCase):
    def test_scope(self):
        origin = "http://127.0.0.1:4321"
        path = "/#token=" + "a"*43
        self.assertEqual(workspace_origin(origin + path), origin)
        self.assertEqual(destination(origin + path, origin, False), "workspace")
        for url in [origin + "00" + path, origin + "@example.org" + path, "file:///tmp",
                    "javascript:alert()", "http://127.0.0.1:70000" + path, origin + "/#token=bad"]:
            self.assertIsNone(workspace_origin(url))
        for url in [origin + "0" + path, "file:///tmp", "javascript:alert()", "https://[invalid"]:
            self.assertEqual(destination(url, origin, True), "deny")
        self.assertEqual(destination("https://example.org", origin, False), "deny")
        self.assertEqual(destination("https://example.org", origin, True), "external")
        self.assertEqual(destination("about:srcdoc", origin, False, subframe=True), "subframe")
        self.assertEqual(destination("about:srcdoc", origin, False, subframe=False), "deny")
        self.assertEqual(destination("about:srcdoc", origin, True, subframe=True), "deny")

    def test_warm_porcelain_theme_resolution(self):
        self.assertEqual(WARM_HEX[False], "#fffefb")
        self.assertEqual(WARM_HEX[True], "#191715")
        self.assertAlmostEqual(WARM_CANVAS[False][0], 255 / 255.0)
        self.assertAlmostEqual(WARM_CANVAS[True][0], 25 / 255.0)
        self.assertTrue(prefers_dark_from_settings(False, "Adwaita", portal_scheme=1))
        self.assertFalse(prefers_dark_from_settings(True, "Yaru-dark", portal_scheme=2))
        self.assertTrue(prefers_dark_from_settings(True, "Adwaita", portal_scheme=0))
        self.assertTrue(prefers_dark_from_settings(False, "Yaru-dark", portal_scheme=None))
        self.assertFalse(prefers_dark_from_settings(False, "Adwaita", portal_scheme=None))
        self.assertTrue(resolve_desktop_theme("dark", False))
        self.assertFalse(resolve_desktop_theme("light", True))
        self.assertTrue(resolve_desktop_theme("system", True))
        self.assertFalse(resolve_desktop_theme("system", False))
        self.assertEqual(parse_desktop_mode_theme('{"mode":"task","theme":"dark"}'), "dark")
        self.assertEqual(parse_desktop_mode_theme({"mode": "chat", "theme": "light"}), "light")
        self.assertEqual(parse_desktop_mode_theme({"theme": "system"}), "system")
        self.assertIsNone(parse_desktop_mode_theme('{"theme":"invalid"}'))
        self.assertIsNone(parse_desktop_mode_theme("not-json"))
        self.assertIn("#191715", canvas_css(True))
        self.assertIn("#fffefb", canvas_css(False))


if __name__ == "__main__":
    unittest.main()
