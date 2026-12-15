import unittest
from desktop import destination, workspace_origin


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


if __name__ == "__main__":
    unittest.main()
