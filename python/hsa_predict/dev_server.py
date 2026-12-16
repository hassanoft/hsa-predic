"""Serveur HTTP minimal (stdlib) exposant EXACTEMENT les mêmes routes que FastAPI.

Usage : tests d'intégration Node <-> Python et développement sans dépendances.
Production : utiliser uvicorn + main.py.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qsl

from .api import Api


def make_server(api, host="127.0.0.1", port=0):
    class H(BaseHTTPRequestHandler):
        def _do(self):
            u = urlparse(self.path)
            n = int(self.headers.get("Content-Length") or 0)
            body = None
            if n:
                try:
                    body = json.loads(self.rfile.read(n))
                except ValueError:
                    return self._send(400, {"ok": False, "error": {"code": "invalid_json", "details": []}})
            st, payload = api.handle(self.command, u.path, dict(parse_qsl(u.query)), body, dict(self.headers))
            self._send(st, payload)

        def _send(self, st, payload):
            data = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(st)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = do_PUT = do_DELETE = _do

        def log_message(self, *a):
            pass

    return ThreadingHTTPServer((host, port), H)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "8000"))
    srv = make_server(Api(), port=port)
    print(f"dev server on 127.0.0.1:{srv.server_address[1]}", flush=True)
    srv.serve_forever()
