"""Short-lived private HTTPS ingress for phone camera frames."""

from base64 import b64encode
from collections import deque
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from ipaddress import ip_address
import json
from pathlib import Path
import re
import secrets
import ssl
from threading import Lock, Thread
from time import monotonic
from urllib.parse import urlparse

WEB = Path(__file__).resolve().parents[1] / "web"
MAX_FRAME = 500_000


class Pairing:
    def __init__(self, origin):
        self.origin = origin
        self.lock = Lock()
        self.slots = {}
        self.failed_claims = deque()

    def prune(self, now):
        self.slots = {key: item for key, item in self.slots.items()
                      if (now - item["received"] < 15 if item["token"] else now < item["expires"])}

    def start(self):
        import qrcode

        with self.lock:
            now = monotonic()
            self.prune(now)
            if len(self.slots) >= 4:
                raise RuntimeError("All phone slots are in use")
            used = {item["code"] for item in self.slots.values()}
            code = f"{secrets.randbelow(1_000_000):06d}"
            while code in used:
                code = f"{secrets.randbelow(1_000_000):06d}"
            invitation = secrets.token_urlsafe(24)
            slot = secrets.token_urlsafe(24)
            self.slots[slot] = {"code": code, "invite": invitation, "expires": now + 120,
                                "token": None, "frame": None, "received": 0, "sequence": 0}
        url = f"{self.origin}/phone.html#{invitation}.{code}"
        buffer = BytesIO()
        qrcode.make(url).save(buffer, format="PNG")
        return {"slot": slot, "code": code, "url": url, "manual_url": f"{self.origin}/phone.html",
                "qr": "data:image/png;base64," + b64encode(buffer.getvalue()).decode("ascii")}

    def claim(self, code, invitation, device):
        if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
            return None
        if not isinstance(invitation, str) or not isinstance(device, str) or not re.fullmatch(r"[a-f0-9-]{36}", device):
            return None
        with self.lock:
            now = monotonic()
            self.prune(now)
            while self.failed_claims and now - self.failed_claims[0] >= 120:
                self.failed_claims.popleft()
            if len(self.failed_claims) >= 6:
                return None
            item = next((item for item in self.slots.values() if not item["token"] and
                         compare_digest(code, item["code"]) and
                         (not invitation or compare_digest(invitation, item["invite"]))), None)
            if not item:
                self.failed_claims.append(now)
                return None
            item["device"] = device
            item["token"] = secrets.token_urlsafe(32)
            item["received"] = now
            return item["token"]

    def phone(self, token, frame=None, disconnect=False):
        with self.lock:
            now = monotonic()
            self.prune(now)
            slot = next((key for key, item in self.slots.items() if item["token"] and
                         compare_digest(token, item["token"])), None)
            if not slot:
                return False
            if disconnect:
                del self.slots[slot]
                return True
            if frame:
                item = self.slots[slot]
                item["frame"] = frame
                item["received"] = now
                item["sequence"] += 1
            return True

    def latest(self, slot):
        with self.lock:
            now = monotonic()
            self.prune(now)
            item = self.slots.get(slot)
            if not item:
                return "disconnected", 0, None, ""
            frame = item["frame"] if now - item["received"] <= 2.5 else None
            return ("connected" if frame else "waiting"), item["sequence"], frame, item.get("device", "")

    def stop(self, slot):
        with self.lock:
            self.slots.pop(slot, None)


def start_phone_ingress(origin, bind, cert, key):
    parsed = urlparse(origin)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or (
            parsed.path or parsed.query or parsed.fragment):
        raise ValueError("Use an HTTPS origin with no trailing slash")
    address = ip_address(bind)
    if address.version != 4 or address.is_unspecified or not address.is_private or address.is_multicast:
        raise ValueError("Bind to a specific private IPv4 interface")
    pairing = Pairing(origin)

    class Phone(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(8)

        def reply(self, status, payload=b"", content_type="application/json"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            assets = {"/phone.html": "text/html; charset=utf-8", "/phone.js": "text/javascript",
                      "/live.css": "text/css"}
            if self.headers.get("Host") != parsed.netloc or self.path not in assets:
                self.reply(404)
                return
            self.reply(200, (WEB / self.path[1:]).read_bytes(), assets[self.path])

        def do_POST(self):
            if self.headers.get("Origin") != origin or self.headers.get("Host") != parsed.netloc:
                self.reply(403)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                limit = MAX_FRAME if self.path == "/frame" else 512
                if not 0 <= size <= limit:
                    raise ValueError
                if self.path == "/claim":
                    data = json.loads(self.rfile.read(size))
                    token = pairing.claim(data.get("code"), data.get("invitation", ""), data.get("device"))
                    self.reply(200, json.dumps({"token": token}).encode()) if token else self.reply(403)
                elif self.path == "/frame" and size:
                    token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                    if not pairing.phone(token):
                        self.reply(403)
                        return
                    frame = self.rfile.read(size)
                    ok = frame.startswith(b"\xff\xd8") and frame.endswith(b"\xff\xd9") and pairing.phone(token, frame)
                    self.reply(204 if ok else 403)
                elif self.path == "/disconnect":
                    token = self.headers.get("Authorization", "").removeprefix("Bearer ")
                    self.reply(204 if pairing.phone(token, disconnect=True) else 403)
                else:
                    self.reply(404)
            except (ValueError, TypeError, AttributeError, OSError):
                self.reply(400)

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)

    class SecureServer(ThreadingHTTPServer):
        def process_request_thread(self, request, address):
            try:
                request.settimeout(8)
                secure = context.wrap_socket(request, server_side=True)
            except OSError:
                request.close()
                return
            super().process_request_thread(secure, address)

    server = SecureServer((bind, parsed.port or 443), Phone)
    Thread(target=server.serve_forever, daemon=True).start()
    return pairing
