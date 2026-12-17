"""UT cho apply-pilot.py trên cây nguồn giả chứa đúng các anchor của Sunshine.

Chạy: python3 -m unittest discover -s pc-agent/sunshine -p 'test_*.py'
Kiểm tra thật với nguồn upstream nằm ở job CI `sunshine-patch` (pc-cloud-ci.yml).
"""

import importlib.util
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("apply_pilot", HERE / "apply-pilot.py")
apply_pilot = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(apply_pilot)

NVHTTP = """\
void serverinfo() {
    tree.put("root.HttpsPort", net::map_port(PORT_HTTPS));
}
int verify() {
      last_verified_client_cert = pem;
}
void launch_route() {
      launch(host_audio, resp, req);
}
void resume_route() {
      resume(host_audio, resp, req);
}
"""

RTSP = """\
    void handle_msg(tcp::socket &sock, launch_session_t &session, msg_t &&req) {
      do_work();
    }
    void accept() {
      auto launch_session {launch_event.view(0s)};
      if (launch_session) {
      }
    }
"""


def make_tree(root, nvhttp=NVHTTP, rtsp=RTSP):
    src = root / "src"
    src.mkdir()
    (src / "nvhttp.cpp").write_text(nvhttp, encoding="utf-8")
    (src / "rtsp.cpp").write_text(rtsp, encoding="utf-8")
    return src


class ApplyPilotTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_applies_every_gate_once(self):
        src = make_tree(self.root)
        apply_pilot.apply(self.root)
        nv = (src / "nvhttp.cpp").read_text(encoding="utf-8")
        rt = (src / "rtsp.cpp").read_text(encoding="utf-8")
        self.assertTrue(nv.startswith('#include "pc_cloud_lease.h"'))
        self.assertTrue(rt.startswith('#include "pc_cloud_lease.h"'))
        self.assertEqual(nv.count('tree.put("root.PcCloudLeaseGate", 1);'), 1)
        self.assertEqual(nv.count("pc_cloud_lease::permits(client_name)"), 1)
        # launch + resume đều bị chặn khi hết hạn.
        self.assertEqual(nv.count("pc_cloud_lease::permits(last_verified_client_name)"), 2)
        self.assertEqual(rt.count("pc_cloud_lease::permits(session.client_name)"), 1)
        self.assertIn("if (launch_session && pc_cloud_lease::permits(launch_session->client_name))", rt)
        self.assertEqual((src / "pc_cloud_lease.h").read_bytes(), (HERE / "pc_cloud_lease.h").read_bytes())

    def test_rejects_already_patched_checkout(self):
        make_tree(self.root)
        apply_pilot.apply(self.root)
        with self.assertRaisesRegex(ValueError, "fresh checkout"):
            apply_pilot.apply(self.root)

    def test_missing_or_duplicate_anchor_leaves_sources_untouched(self):
        cases = {
            "missing": NVHTTP.replace("      resume(host_audio, resp, req);\n", ""),
            "duplicate": NVHTTP + "      launch(host_audio, resp, req);\n",
        }
        for name, nvhttp in cases.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                src = make_tree(root, nvhttp=nvhttp)
                with self.assertRaisesRegex(ValueError, "Expected one matching"):
                    apply_pilot.apply(root)
                self.assertEqual((src / "nvhttp.cpp").read_text(encoding="utf-8"), nvhttp)
                self.assertEqual((src / "rtsp.cpp").read_text(encoding="utf-8"), RTSP)
                self.assertFalse((src / "pc_cloud_lease.h").exists())


if __name__ == "__main__":
    unittest.main()
