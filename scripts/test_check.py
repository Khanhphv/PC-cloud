import contextlib
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import check


class ModuleSelectionTests(unittest.TestCase):
    def test_modules_for(self):
        cases = [
            (["README.md", "pc-server/main.go"], []),
            (["pc-agent/main.go"], ["pc-agent"]),
            (["pc-simulator/sim.go"], ["pc-simulator", "pc-server-nest"]),
            (["pc-client/app/main.cpp"], ["pc-client", "it-network"]),
            ([".github/workflows/pc-cloud-ci.yml"], check.MODULES),
        ]
        for paths, expected in cases:
            with self.subTest(paths=paths):
                self.assertEqual(check.modules_for(paths), expected)


class FindNodeTests(unittest.TestCase):
    def test_skips_old_node_first_in_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            name = "node.exe" if check.WINDOWS else "node"
            old, new = Path(tmp, "old", name), Path(tmp, "new", name)
            for node in (old, new):
                node.parent.mkdir()
                node.touch()
            env = {"PATH": os.pathsep.join([str(old.parent), str(new.parent)]), "LOCALAPPDATA": tmp}
            versions = {str(old): 20, str(new): 24}
            with mock.patch.dict(os.environ, env, clear=True), \
                    mock.patch.object(check, "node_major", side_effect=versions.get):
                self.assertEqual(check.find_node(), new)

    def test_reports_missing_node(self):
        with mock.patch.dict(os.environ, {"PATH": "", "LOCALAPPDATA": ""}, clear=True):
            with self.assertRaises(check.CheckError):
                check.find_node()


class QtVersionTests(unittest.TestCase):
    def test_compares_numerically(self):
        kits = ["F:/Qt/6.9.3/msvc2022_64/bin/qmake.exe", "F:/Qt/6.12.1/msvc2022_64/bin/qmake.exe"]
        self.assertEqual(max(kits, key=check.qt_version), kits[1])


class QtResultTests(unittest.TestCase):
    def test_summary_keeps_failures_from_every_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "pilot").mkdir()
            Path(tmp, check.QT_RESULTS).write_text("Config: Qt\nPASS   : A::ok()\nTotals: 1 passed, 0 failed\n")
            Path(tmp, "pilot", check.QT_RESULTS).write_text("FAIL!  : B::bad() x\nTotals: 0 passed, 1 failed\n")
            self.assertCountEqual(check.qt_summary(tmp), [
                "Totals: 1 passed, 0 failed", "FAIL!  : B::bad() x", "Totals: 0 passed, 1 failed"])

    def test_no_results_is_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(check, "run"), \
                contextlib.redirect_stdout(io.StringIO()), self.assertRaises(check.CheckError):
            check.run_qt_tests([], tmp)


class MainTests(unittest.TestCase):
    def run_main(self, checks):
        with mock.patch.dict(check.CHECKS, checks), contextlib.redirect_stdout(io.StringIO()) as out:
            return check.main(["all"]), out.getvalue()

    def test_failure_does_not_stop_other_modules(self):
        ran = []

        def ok(module, _tmp):
            ran.append(module)

        def fail(module, _tmp):
            ran.append(module)
            raise check.CheckError("hỏng")

        code, out = self.run_main({m: ok for m in check.MODULES} | {"pc-agent": fail})
        self.assertEqual(code, 1)
        self.assertEqual(ran, check.MODULES)
        self.assertIn("LỖI  pc-agent", out)

    def test_skipped_is_shown_but_does_not_fail(self):
        def skip(*_):
            raise check.CheckSkipped("không có Docker")

        code, out = self.run_main({m: (lambda *_: None) for m in check.MODULES} | {"it-network": skip})
        self.assertEqual(code, 0)
        self.assertIn("BỎ QUA it-network", out)

    def test_all_pass(self):
        code, _ = self.run_main({m: (lambda *_: None) for m in check.MODULES})
        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
