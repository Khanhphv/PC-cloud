"""Sunshine giả: chỉ trả /serverinfo cho bước tìm PC. Sunshine thật chạy trên Windows, thuộc bài IT máy cho thuê."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

INFO = b"""<?xml version="1.0" encoding="utf-8"?><root status_code="200"><hostname>PC-1</hostname>
<appversion>7.1.431.-1</appversion><GfeVersion>3.23.0.74</GfeVersion><uniqueid>it-host-uuid</uniqueid>
<HttpsPort>47984</HttpsPort><ExternalPort>47989</ExternalPort><mac>00:00:00:00:00:00</mac><LocalIP>127.0.0.1</LocalIP>
<ServerCodecModeSupport>259</ServerCodecModeSupport><PairStatus>0</PairStatus><currentgame>0</currentgame>
<state>SUNSHINE_SERVER_FREE</state></root>"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        found = self.path.startswith("/serverinfo")
        self.send_response(200 if found else 404)
        self.send_header("Content-Length", str(len(INFO) if found else 0))
        self.end_headers()
        if found:
            self.wfile.write(INFO)

    def log_message(self, *args):
        pass


ThreadingHTTPServer(("127.0.0.1", 47989), Handler).serve_forever()
