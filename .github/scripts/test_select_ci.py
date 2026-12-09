import unittest

from select_ci import select


class SelectionTests(unittest.TestCase):
    def test_selection(self):
        cases = [
            (["README.md", "pc-client/README.md"], True, [], False, False),
            (["pc-server/dashboard.html"], True, ["pc-server"], False, False),
            (["pc-agent/go.mod", "pc-simulator/main.go"], False, ["pc-agent", "pc-simulator"], False, False),
            (["pc-client/tests/example.cpp"], False, [], True, False),
            (["pc-client/app.cpp"], True, ["pc-agent"], True, True),
            (["pc-agent/main.go"], True, ["pc-agent"], True, True),
            ([".github/workflows/pc-cloud-ci.yml"], True, ["pc-server", "pc-agent", "pc-simulator"], True, True),
        ]
        for paths, main, modules, client, release in cases:
            with self.subTest(paths=paths):
                result = select(paths, main)
                self.assertEqual([row["module"] for row in result["matrix"]["include"]], modules)
                self.assertEqual((result["go"], result["client"], result["release"]),
                                 (bool(modules), client, release))
