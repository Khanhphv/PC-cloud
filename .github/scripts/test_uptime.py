import http.server
import threading
import unittest
from unittest import mock

import uptime


class UptimeTests(unittest.TestCase):
    def test_short_outage_is_not_down(self):
        replies = {"a": [None], "b": ["HTTP 502", "HTTP 502", None]}
        sleeps = []
        down = uptime.find_down({"A": "a", "B": "b"}, lambda url: replies[url].pop(0), sleeps.append)
        self.assertEqual(down, {})
        self.assertEqual(len(sleeps), 2)  # "A" chạy rồi thì không hỏi lại

    def test_long_outage_is_down(self):
        down = uptime.find_down({"A": "a", "B": "b"}, lambda url: "timeout" if url == "b" else None, lambda _: None)
        self.assertEqual(down, {"B": "timeout"})

    def test_reports_each_transition_once(self):
        down = {"Server": "HTTP 502"}
        issue = {"number": 1, "title": uptime.title(down)}
        self.assertEqual(uptime.plan({}, None)[0], None)
        action, message = uptime.plan(down, None)
        self.assertEqual(action, "open")
        self.assertIn("Server: HTTP 502", message)
        self.assertEqual(uptime.plan({"Server": "timeout"}, issue)[0], None)  # vẫn sập, chỉ khác lý do
        self.assertEqual(uptime.plan({**down, "DERP": "timeout"}, issue)[0], "update")
        self.assertEqual(uptime.plan({}, issue)[0], "close")

    def test_ignores_issues_from_other_people(self):
        listed = '[{"number":2,"title":"x","author":{"login":"someone"}},{"number":1,"title":"y","author":{"login":"app/github-actions"}}]'
        with mock.patch.object(uptime, "gh", return_value=listed):
            self.assertEqual(uptime.open_issue()["number"], 1)
        with mock.patch.object(uptime, "gh", return_value="[]"):
            self.assertIsNone(uptime.open_issue())

    def test_probe_and_discord_over_http(self):
        received = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200 if self.path == "/ok" else 503)
                self.end_headers()

            def do_POST(self):
                received.append((self.headers["User-Agent"], self.rfile.read(int(self.headers["Content-Length"]))))
                self.send_response(204)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        self.assertIsNone(uptime.probe(base + "/ok"))
        self.assertEqual(uptime.probe(base + "/bad"), "HTTP 503")
        self.assertTrue(uptime.probe("http://127.0.0.1:1/"))
        uptime.notify_discord(base + "/hook", "x" * 5000)
        self.assertNotIn("Python", received[0][0])
        self.assertLess(len(received[0][1]), 2100)

    def test_discord_failure_still_opens_the_issue_without_leaking_the_webhook(self):
        env = {"DISCORD_WEBHOOK": "https://discord.test/secret-token", "GITHUB_SERVER_URL": "https://github.test",
               "GITHUB_REPOSITORY": "a/b", "GITHUB_RUN_ID": "7"}
        calls = []
        with mock.patch.dict("os.environ", env), mock.patch.object(uptime, "find_down", return_value={"Server": "HTTP 502"}), \
                mock.patch.object(uptime, "gh", side_effect=lambda *args: calls.append(args) or "[]"), \
                mock.patch.object(uptime, "notify_discord", side_effect=ValueError("https://discord.test/secret-token")), \
                mock.patch("builtins.print") as output, self.assertRaises(SystemExit):
            uptime.main()
        self.assertIn("create", [args[1] for args in calls if args[0] == "issue"])
        self.assertNotIn("secret-token", str(output.call_args_list))


if __name__ == "__main__":
    unittest.main()
