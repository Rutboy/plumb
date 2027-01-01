"""Opt-in Plumb compatibility drill. Only disposable data and loopback TLS."""
import base64
import collections
import http.client
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
from wsgiref.simple_server import make_server, WSGIRequestHandler

import radicale


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def certificates(root):
    tool = shutil.which("openssl") or r"C:\Program Files\Git\usr\bin\openssl.exe"
    def run(*args):
        subprocess.run([tool, *args], cwd=root, check=True, stderr=subprocess.PIPE)
    (root / "extensions").write_text(
        "subjectAltName=DNS:fixture.example.test,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
    run("req", "-new", "-newkey", "rsa:2048", "-nodes", "-x509", "-subj",
        "/CN=TemporaryCA", "-days", "1", "-keyout", "ca.key", "-out", "ca.pem",
        "-addext", "basicConstraints=critical,CA:TRUE",
        "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    run("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj",
        "/CN=fixture.example.test", "-keyout", "leaf.key", "-out", "leaf.csr")
    run("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key",
        "-CAcreateserial", "-days", "1", "-extfile", "extensions", "-out", "leaf.pem")


def feed(n):
    def event(uid, summary, day=1, extra=""):
        return (f"BEGIN:VEVENT\nUID:{uid}\nDTSTAMP:20270101T000000Z\n"
                f"DTSTART:2027030{day}T090000Z\nDTEND:2027030{day}T100000Z\n"
                f"SUMMARY:{summary}\n{extra}END:VEVENT\n")
    if n == 0:
        body = event("control", "Control")
    else:
        body = event("rec", "Recurring", extra="RRULE:FREQ=DAILY;COUNT=3\n")
        body += event("stable", "Draft" if n == 1 else "Revised", 5)
        if n == 1:
            body += event("removed", "Before")
        else:
            body += event("rec", "Moved", 4, "RECURRENCE-ID:20270302T090000Z\n")
            body += event("added", "After")
    return ("BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Plumb//Test//EN\n" +
            body + "END:VCALENDAR\n").replace("\n", "\r\n").encode()


def drill(root):
    if radicale.VERSION != "3.9.4":
        raise RuntimeError("Use Radicale 3.9.4")
    certificates(root)
    config = root / "config"
    config.write_text(f"""[auth]
type = htpasswd
htpasswd_filename = {root / 'users'}
htpasswd_encryption = plain
[storage]
filesystem_folder = {root / 'data'}
[logging]
level = error
""", encoding="utf-8")
    (root / "users").write_text("tester:synthetic-pass\n")
    os.environ["RADICALE_CONFIG"] = str(config)
    counts = collections.Counter()
    writes = []
    def app(env, start):
        path = env["PATH_INFO"]
        method = env["REQUEST_METHOD"]
        counts[method] += 1
        if path in ("/control.ics", "/mutable.ics"):
            n = counts[path] = counts[path] + 1
            if path == "/control.ics":
                n = 0
            status, data = "200 OK", feed(n)
            if n == 2:
                status, data = "503 Service Unavailable", b""
            if n == 3:
                data = b"not a calendar"
            if n == 5:
                status, data = "403 Forbidden", b""
            start(status, [("Content-Type", "text/calendar"), ("ETag", f'"{n}"')])
            return [data]
        if method in ("PUT", "DELETE"):
            writes.append((method, path, env.get("HTTP_IF_NONE_MATCH"), env.get("HTTP_IF_MATCH")))
        return radicale.application(env, start)

    with make_server("127.0.0.1", 0, app, handler_class=Quiet) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(root / "leaf.pem", root / "leaf.key")
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        client = ssl.create_default_context(cafile=str(root / "ca.pem"))
        def read(method, path, data=None):
            conn = http.client.HTTPSConnection("127.0.0.1", server.server_port, context=client, timeout=10)
            try:
                auth = base64.b64encode(b"tester:synthetic-pass").decode()
                conn.request(method, path, data, {"Authorization": "Basic " + auth,
                             "Content-Type": "application/xml", "Depth": "0"})
                response = conn.getresponse()
                return response.status, response.read()
            finally:
                conn.close()

        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            status, _ = read("MKCALENDAR", "/tester/drill/",
                b'<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">'
                b'<D:set><D:prop><D:displayname>Drill</D:displayname></D:prop></D:set></C:mkcalendar>')
            if status != 201:
                raise RuntimeError(f"MKCALENDAR {status}")
            env = dict(os.environ, PLUMB_DRILL_PORT=str(server.server_port),
                       PLUMB_DRILL_CA=str(root / "ca.pem"))
            subprocess.run(["cargo", "test", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
                            "--lib", "independent::", "--", "--ignored", "--nocapture",
                            "--test-threads=1"], env=env, check=True, timeout=600)
            if ([w[0] for w in writes] != ["PUT", "PUT", "PUT", "DELETE"] or
                    len({w[1] for w in writes}) != 1 or writes[0][2] != "*" or
                    not all(w[3] and w[3].startswith('"') for w in writes[1:]) or
                    len({w[3] for w in writes[1:]}) != 3 or read("GET", writes[0][1])[0] != 404):
                raise RuntimeError("Unexpected write sequence or remaining resource")
        finally:
            server.shutdown()
            thread.join()
            print("Radicale", radicale.VERSION, dict(counts), "event writes", len(writes))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        drill(Path(folder))
