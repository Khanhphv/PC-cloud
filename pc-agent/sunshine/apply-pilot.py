#!/usr/bin/env python3
"""Install the PC Cloud connection gate in the pinned Sunshine source tree."""

import argparse
from pathlib import Path


def insert(source, anchor, prefix="", suffix=""):
    if source.count(anchor) != 1:
        raise ValueError(f"Expected one matching Sunshine source location for {anchor!r}")
    return source.replace(anchor, prefix + anchor + suffix, 1)


def apply(root):
    src = root / "src"
    nvhttp = src / "nvhttp.cpp"
    rtsp = src / "rtsp.cpp"
    header = src / "pc_cloud_lease.h"
    if header.exists():
        raise ValueError("Use a fresh checkout of the pinned Sunshine tag")
    nv = '#include "pc_cloud_lease.h"\n\n' + nvhttp.read_text(encoding="utf-8")
    rt = '#include "pc_cloud_lease.h"\n\n' + rtsp.read_text(encoding="utf-8")
    nv = insert(nv, '    tree.put("root.HttpsPort", net::map_port(PORT_HTTPS));',
                prefix='    tree.put("root.PcCloudLeaseGate", 1);\n')
    nv = insert(nv, "      last_verified_client_cert = pem;", prefix='''      if (!pc_cloud_lease::permits(client_name)) {
        return 0;
      }
''')
    for route in ("launch", "resume"):
        nv = insert(nv, f"      {route}(host_audio, resp, req);", prefix='''      if (!pc_cloud_lease::permits(last_verified_client_name)) {
        resp->write("<root status_code=\\"403\\" status_message=\\"PC Cloud lease unavailable\\"/>");
        resp->close_connection_after_response = true;
        return;
      }
''')
    rt = insert(rt, "    void handle_msg(tcp::socket &sock, launch_session_t &session, msg_t &&req) {", suffix='''
      if (!pc_cloud_lease::permits(session.client_name)) {
        respond(sock, session, nullptr, 403, "PC CLOUD LEASE UNAVAILABLE", req->sequenceNumber, {});
        boost::system::error_code error;
        sock.close(error);
        return;
      }''')
    accept = "      auto launch_session {launch_event.view(0s)};\n"
    condition = "      if (launch_session"
    rt = insert(rt, accept + condition, suffix=" && pc_cloud_lease::permits(launch_session->client_name)")
    header.write_bytes(Path(__file__).with_name(header.name).read_bytes())
    nvhttp.write_text(nv, encoding="utf-8")
    rtsp.write_text(rt, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path, help="Sunshine source checked out at the commit pinned in upstream.env")
    apply(parser.parse_args().checkout)
