"""python3 speedtest.py [--cap-mb 500]

Measures this computer's internet speed: download, then upload, about 5 s each over several
connections at once. orgchart.py runs it, and only when the person pressed "Measure now" in Settings
or asked Claude for it (README, "Network speed"). A process of its own, so that the page server's
work and the test don't slow each other down, and so that it can be stopped at any moment.

It uses Cloudflare's public speed test, the same two addresses as Cloudflare's own open-source client
(github.com/cloudflare/speedtest). A request holds nothing but a number of bytes and a generic
User-Agent; the upload is random bytes. The result is not sent anywhere.

Prints JSON lines: progress {"phase", "done", "mbps"}, then one last line {"ok": true, "down_mbps",
"up_mbps", ...} or {"ok": false, "error"}. TEAM_KIT_SPEEDTEST_URL points it at another server (tests).
"""
import errno, http.client, json, os, socket, ssl, sys, threading, time
from urllib.parse import urlparse

BASE = os.environ.get("TEAM_KIT_SPEEDTEST_URL") or "https://speed.cloudflare.com"
CONNECTIONS = 6         # as many as a browser opens to one site
SECONDS = 5.0           # the most per direction
DOWN_SHARE = 0.6        # of the data cap
REQUEST = {"down": 50_000_000, "up": 25_000_000}  # bytes per request
CONNECT_WAIT = 6        # seconds to get connected, and to see the first byte
RAMP, RAMP_SHARE = 1.5, 0.4  # left out at the start: this many seconds, at most this share of the run
TOO_LITTLE = 100_000    # fewer bytes than this in one direction is no measurement
HEADERS = {"User-Agent": "speed-test/1.0", "Accept": "*/*"}


class Failed(Exception):
    pass


def say(**kw):
    print(json.dumps(kw), flush=True)


def why(err, host):
    """What went wrong, in words for the person."""
    if isinstance(err, Failed):
        return str(err)
    if isinstance(err, socket.gaierror) or getattr(err, "errno", None) in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN):
        return f"offline: {host} can't be found from this computer"
    if isinstance(err, ConnectionRefusedError):
        return f"refused: {host} did not accept the connection"
    if isinstance(err, ssl.SSLError):
        return f"no safe connection to {host} ({getattr(err, 'verify_message', '') or getattr(err, 'reason', '') or 'TLS error'}); a firewall or proxy may be in between"
    if isinstance(err, TimeoutError):
        return f"no answer from {host} within {CONNECT_WAIT} s: offline, blocked or very slow"
    return f"the connection to {host} broke off ({getattr(err, 'strerror', None) or type(err).__name__})"


class Direction:
    """One direction over CONNECTIONS connections. The threads only count bytes; run() reads the counts."""

    def __init__(self, phase, cap):
        u = urlparse(BASE)
        self.phase, self.cap, self.host, self.port, self.tls = phase, cap, u.hostname, u.port, u.scheme == "https"
        self.counts = [0] * CONNECTIONS
        self.conns, self.errors, self.refused, self.lock = {}, [], None, threading.Lock()
        self.stop, self.go = threading.Event(), threading.Event()
        self.ready = threading.Semaphore(0)

    def connect(self, i):
        c = (http.client.HTTPSConnection(self.host, self.port, timeout=CONNECT_WAIT, context=ssl.create_default_context())
             if self.tls else http.client.HTTPConnection(self.host, self.port, timeout=CONNECT_WAIT))
        c.connect()
        with self.lock:
            self.conns[i] = c
        return c

    def check(self, resp):
        if resp.status != 200:
            self.refused = f"refused: {self.host} answered {resp.status}" + (" (too many tests for now; try again later)" if resp.status == 429 else "")
            raise Failed(self.refused)

    def down(self, i, c):
        c.request("GET", f"/__down?bytes={REQUEST['down']}", headers=HEADERS)
        r = c.getresponse()
        self.check(r)
        left, first = r.length, len(r.read1(1 << 16))  # what came along with the headers
        if left is None:
            raise Failed(f"{self.host} answered in a way this test doesn't know (no Content-Length)")
        self.counts[i] += first
        left -= first
        # From the socket itself: through the response object Python stopped at about 1.3 Gbit/s.
        buf = memoryview(bytearray(1 << 18))
        while left > 0 and not self.stop.is_set():
            n = c.sock.recv_into(buf[:left])
            if not n:
                raise ConnectionResetError(errno.ECONNRESET, "closed by the server")
            self.counts[i] += n
            left -= n
        r.close()  # read to its end: the connection takes the next request

    def up(self, i, c, block=memoryview(os.urandom(1 << 20))):
        n = REQUEST["up"]
        c.putrequest("POST", "/__up", skip_accept_encoding=True)
        for k, v in {**HEADERS, "Content-Type": "application/octet-stream", "Content-Length": str(n)}.items():
            c.putheader(k, v)
        c.endheaders()
        sent = 0
        try:
            while sent < n and not self.stop.is_set():
                at = sent % len(block)
                k = c.sock.send(block[at:at + min(1 << 16, n - sent)])
                sent += k
                self.counts[i] += k
        except OSError:  # a refusal can come before the whole body is sent: its answer says why
            if self.stop.is_set():
                return
            try:
                r = c.getresponse()
            except (OSError, http.client.HTTPException):
                r = None
            if r:
                self.check(r)
            raise
        if not self.stop.is_set():
            r = c.getresponse()
            self.check(r)
            r.read()

    def work(self, i):
        c = None
        for attempt in range(3):  # a connection that breaks off is opened again, twice
            try:
                c = c or self.connect(i)
                if attempt == 0:
                    self.ready.release()
                self.go.wait()
                while not self.stop.is_set():
                    getattr(self, self.phase)(i, c)
                return
            except (OSError, Failed, http.client.HTTPException) as err:
                if self.stop.is_set():
                    return
                self.errors.append(err)
                if attempt == 0 and c is None:
                    self.ready.release()
                    return
                if isinstance(err, Failed):
                    return
                c = None

    def run(self):
        threads = [threading.Thread(target=self.work, args=(i,), daemon=True) for i in range(CONNECTIONS)]
        for t in threads:
            t.start()
        until = time.monotonic() + CONNECT_WAIT + 1
        for _ in threads:
            self.ready.acquire(timeout=max(0, until - time.monotonic()))
        if not self.conns:
            raise Failed(why(self.errors[0] if self.errors else TimeoutError(), self.host))
        self.go.set()
        asked = time.monotonic()
        while not sum(self.counts):
            if self.refused or time.monotonic() - asked > CONNECT_WAIT or not any(t.is_alive() for t in threads):
                self.end(threads)
                raise Failed(self.refused or why(self.errors[-1] if self.errors else TimeoutError(), self.host))
            time.sleep(0.005)
        t0 = time.monotonic()
        seen = [(0.0, sum(self.counts))]  # (seconds, bytes so far)
        told = 0
        while True:
            time.sleep(0.02)
            now, n = time.monotonic() - t0, sum(self.counts)
            seen.append((now, n))
            if self.refused or now >= SECONDS or n >= self.cap or not any(t.is_alive() for t in threads):
                break
            if now - told >= 0.25:
                told = now
                say(phase=self.phase, done=round(max(now / SECONDS, n / self.cap), 3), mbps=round(rate(seen, now - 1), 1))
        self.end(threads)
        if self.refused:
            raise Failed(self.refused)
        if n < TOO_LITTLE:
            raise Failed(f"too slow to measure: only {n // 1000} KB in {now:.0f} s")
        if now < SECONDS and n < self.cap:  # every connection broke off for good
            raise Failed(why(self.errors[-1], self.host))
        return rate(seen, min(RAMP, RAMP_SHARE * now)), n, now

    def end(self, threads):
        """Stops sending and receiving at once, also in a thread that waits for the network."""
        self.stop.set()
        self.go.set()
        with self.lock:
            for c in self.conns.values():
                try:  # not SSLSocket.shutdown: that one takes the encryption off under the other thread
                    socket.socket.shutdown(c.sock, socket.SHUT_RDWR)
                except (OSError, AttributeError, TypeError):
                    pass
        for t in threads:
            t.join(0.5)


def rate(seen, start):
    """Mbit/s from `start` seconds to the last reading: the average, so a short burst doesn't count as the speed."""
    a = next((s for s in seen if s[0] >= start), seen[0])
    b = seen[-1]
    return (b[1] - a[1]) * 8 / 1e6 / (b[0] - a[0]) if b[0] > a[0] else 0.0


def main(cap):
    out = {}
    used = 0
    try:
        for phase, share in (("down", DOWN_SHARE), ("up", 1 - DOWN_SHARE)):
            say(phase=phase, done=0, mbps=None)
            mbps, n, secs = Direction(phase, cap * share).run()
            used += n
            out[phase + "_mbps"] = round(mbps, 1)
            if secs < 1:
                out["note"] = "the data limit was reached in under a second, so the real maximum may be higher"
    except Failed as err:
        half = f"download was {out['down_mbps']:g} Mbit/s, but the upload failed: " if out else ""
        return say(ok=False, error=half + str(err), used_mb=round(used / 1e6))
    say(ok=True, used_mb=round(used / 1e6), **out)


if __name__ == "__main__":
    a = sys.argv[1:]
    main(float(a[a.index("--cap-mb") + 1]) * 1e6 if "--cap-mb" in a else 500e6)
    sys.stdout.flush()
    os._exit(0)  # not waiting for a thread that still hangs in a connection
