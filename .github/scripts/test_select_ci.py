import unittest

from select_ci import select


class SelectionTests(unittest.TestCase):
    def test_selection(self):
        # (paths, main, go modules, client, server, release)
        cases = [
            (["README.md", "pc-client/README.md"], True, [], False, False, False),
            (["pc-server/dashboard.html", "pc-server/main.go"], True, [], False, False, False),
            (["pc-server-nest/src/main.ts"], True, [], False, True, False),
            (["pc-simulator/main.go"], False, ["pc-simulator"], False, True, False),
            (["pc-agent/go.mod", "pc-simulator/main.go"], False, ["pc-agent", "pc-simulator"], False, True, False),
            (["pc-client/tests/example.cpp"], False, [], True, False, False),
            (["pc-client/app.cpp"], True, ["pc-agent"], True, False, True),
            (["pc-agent/main.go"], True, ["pc-agent"], True, False, True),
            ([".github/workflows/pc-cloud-ci.yml"], True, ["pc-agent", "pc-simulator"], True, True, True),
        ]
        for paths, main, modules, client, server, release in cases:
            with self.subTest(paths=paths):
                result = select(paths, main)
                self.assertEqual([row["module"] for row in result["matrix"]["include"]], modules)
                self.assertEqual((result["go"], result["client"], result["server"], result["release"]),
                                 (bool(modules), client, server, release))

    def test_caddyfile(self):
        # (paths, chạy job caddy validate, các job khác)
        cases = [
            (["pc-server/headscale/Caddyfile"], True, False),
            (["pc-server/headscale/Caddyfile", "pc-server/headscale/README.md"], True, False),
            (["pc-server/headscale/docker-compose.yml"], False, False),
            (["pc-server-nest/src/main.ts"], False, True),
            ([".github/workflows/pc-cloud-ci.yml"], True, True),
        ]
        for paths, caddy, others in cases:
            with self.subTest(paths=paths):
                result = select(paths, False)
                self.assertEqual(result["caddy"], caddy)
                self.assertEqual(result["server"], others)

    def test_network_it(self):
        # (paths, main, chạy bài IT mạng)
        cases = [
            (["pc-client/app/backend/pccloudclient.cpp"], False, True),
            (["pc-client/README.md"], False, False),
            (["pc-server-nest/src/hosts/headscale-http.ts"], False, True),
            (["pc-server-nest/src/main.ts"], False, False),
            (["pc-server/headscale/docker-compose.yml"], False, True),
            (["pc-server/main.go"], False, False),
            (["pc-agent/internal/hostsetup/hostsetup.go"], False, True),
            (["pc-agent/internal/hostsetup/tailnet_switch.go"], False, True),
            (["pc-agent/main.go"], False, False),
            # main-release chờ bài này: bị bỏ qua thì bản build main cũng bị bỏ qua.
            (["pc-agent/main.go"], True, True),
            ([".github/workflows/pc-cloud-ci.yml"], False, True),
        ]
        for paths, main, network in cases:
            with self.subTest(paths=paths):
                self.assertEqual(select(paths, main)["network"], network)

    def test_sunshine_patch(self):
        # (paths, chạy job sunshine-pilot)
        cases = [
            (["pc-agent/sunshine/apply-pilot.py"], True),
            (["pc-agent/sunshine/README.md"], False),
            (["pc-agent/main.go"], False),
            (["pc-server-nest/src/main.ts"], False),
            ([".github/workflows/pc-cloud-ci.yml"], True),
        ]
        for paths, sunshine in cases:
            with self.subTest(paths=paths):
                self.assertEqual(select(paths, False)["sunshine"], sunshine)


if __name__ == "__main__":
    unittest.main()
