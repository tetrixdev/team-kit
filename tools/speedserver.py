"""python3 tools/speedserver.py [--mbps N] [--tls DIR] [--mode ok|429|429up|cut|stall]

A local stand-in for the speed test service (speedtest.py), for tests without using data: GET
/__down?bytes=N and POST /__up on a free port of 127.0.0.1, printed as the first line. --mbps limits
each direction, shared by all connections; it takes uploads in no faster than that and answers
GET /stats with the bytes per direction. --tls DIR serves https with DIR/cert.pem and DIR/key.pem.
--mode: refuse (429), refuse only uploads (429up), break every connection off after 200 KB (cut), or
accept and never answer (stall).
"""
import json, ssl, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

A = sys.argv[1:]
opt = lambda k, d=None: A[A.index(k) + 1] if k in A else d
RATE, MODE, TLS = float(opt("--mbps", 0)) * 1e6 / 8, opt("--mode", "ok"), opt("--tls")
BLOCK = bytes(1 << 16)
STATS = {"down": 0, "up": 0, "requests": 0, "headers": {}}
LOCK, FREE = threading.Lock(), {"down": 0.0, "up": 0.0}


def pace(way, n):
    with LOCK:
        STATS[way] += n
        if not RATE:
            return
        FREE[way] = at = max(FREE[way], time.monotonic()) + n / RATE
    time.sleep(max(0, at - time.monotonic()))


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    rbufsize = 1 << 16

    def log_message(self, *a):
        pass

    def answer(self, status, body=b"", length=None):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body) if length is None else length))
        self.end_headers()
        self.wfile.write(body)

    def begin(self):
        STATS["requests"] += 1
        STATS["headers"] = dict(self.headers)
        if MODE == "stall":
            time.sleep(60)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/stats":
            return self.answer(200, json.dumps(STATS).encode())
        self.begin()
        if MODE == "429":
            return self.answer(429)
        left, sent = int(parse_qs(u.query)["bytes"][0]), 0
        self.answer(200, length=left)
        step = 4096 if RATE and RATE < 1e6 else len(BLOCK)
        try:
            while left:
                n = min(left, step)
                pace("down", n)
                self.wfile.write(BLOCK[:n])
                left -= n; sent += n
                if MODE == "cut" and sent > 200_000:
                    self.close_connection = True
                    return self.connection.close()
        except OSError:
            self.close_connection = True

    def do_POST(self):
        self.begin()
        left = int(self.headers["Content-Length"])
        if MODE in ("429", "429up"):
            self.close_connection = True
            return self.answer(429)
        try:
            while left:
                data = self.rfile.read1(min(left, 4096 if RATE and RATE < 1e6 else 1 << 16))
                if not data:
                    break
                pace("up", len(data))
                left -= len(data)
            self.answer(200)
        except OSError:
            self.close_connection = True


ThreadingHTTPServer.daemon_threads = True
srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
srv.handle_error = lambda *a: None
if TLS:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(f"{TLS}/cert.pem", f"{TLS}/key.pem")
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
print(f"{'https' if TLS else 'http'}://localhost:{srv.server_address[1]}", flush=True)
srv.serve_forever()
