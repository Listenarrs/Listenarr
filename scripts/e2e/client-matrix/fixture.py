import http.server
import re
import socketserver
import threading
import zlib
from pathlib import Path

payloads = {name: Path(f'/fixtures/matrix/{name}.wav').read_bytes() for name in ('01', '02')}
article_names = {f'{client}-{part}': part for client in ('sabnzbd', 'nzbget') for part in payloads}

def article(name):
    part = article_names[name]
    payload = payloads[part]
    lines = [f'=ybegin line=128 size={len(payload)} name={part}.wav'.encode()]
    line = bytearray()
    for b in payload:
        v = (b + 42) % 256
        enc = bytes((61, (v + 64) % 256)) if v in (0, 10, 13, 61) else bytes((v,))
        if len(line) + len(enc) > 128:
            lines.append(bytes(line)); line.clear()
        line.extend(enc)
    if line: lines.append(bytes(line))
    lines.append(f'=yend size={len(payload)} crc32={zlib.crc32(payload):08x}'.encode())
    return b'\r\n'.join(b'.'+l if l.startswith(b'.') else l for l in lines) + b'\r\n'

class News(socketserver.StreamRequestHandler):
    def handle(self):
        def send(b): self.wfile.write(b+b'\r\n'); self.wfile.flush()
        send(b'200 Fixture NNTP ready')
        while raw := self.rfile.readline():
            cmd, _, arg = raw.strip().partition(b' ')
            cmd=cmd.upper(); print(cmd, arg, flush=True)
            if cmd == b'CAPABILITIES': send(b'101 Capability list\r\nVERSION 2\r\nREADER\r\nAUTHINFO USER\r\n.')
            elif cmd == b'MODE': send(b'200 Reader ready')
            elif cmd == b'AUTHINFO': send(b'381 Password required' if arg.upper().startswith(b'USER') else b'281 Authentication accepted')
            elif cmd == b'GROUP': send(b'211 1 1 1 alt.binaries.test')
            elif cmd in (b'BODY', b'ARTICLE', b'HEAD', b'STAT'):
                name = arg.strip(b'<>').split(b'@')[0].decode(errors='replace')
                if name not in article_names: send(b'430 No such article'); continue
                code = {b'BODY':b'222',b'ARTICLE':b'220',b'HEAD':b'221',b'STAT':b'223'}[cmd]
                send(code+b' 1 '+arg)
                if cmd == b'STAT': continue
                if cmd in (b'ARTICLE',b'HEAD'): send(b'From: Fixture <fixture@example.invalid>\r\nNewsgroups: alt.binaries.test\r\nSubject: Fixture\r\nMessage-ID: '+arg+b'\r\nDate: Fri, 11 Dec 2026 00:00:00 +0000')
                if cmd == b'ARTICLE': send(b'')
                if cmd != b'HEAD': self.wfile.write(article(name))
                send(b'.')
            elif cmd == b'QUIT': send(b'205 Closing'); break
            elif cmd == b'DATE': send(b'111 20261211000000')
            else: send(b'500 Unsupported fixture command')

class Http(http.server.BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        self.serve(True)

    def serve(self, body):
        path = self.path.split('?')[0]
        if path.startswith('/torrent/Bundle/') and path.rsplit('/',1)[-1] in ('01.wav', '02.wav'):
            data = payloads[path.rsplit('/',1)[-1][:-4]]
            r = self.headers.get('Range')
            if r:
                match = re.fullmatch(r'bytes=(\d+)-(\d*)', r)
                if not match: self.send_error(416); return
                start = int(match[1]); end = min(int(match[2]) if match[2] else len(data)-1, len(data)-1)
                if start > end: self.send_error(416); return
                self.send_response(206); self.send_header('Content-Range', f'bytes {start}-{end}/{len(data)}')
                data = data[start:end+1]
            else: self.send_response(200)
            self.send_header('Content-Type','audio/wav'); self.send_header('Accept-Ranges','bytes')
            self.send_header('Content-Length',str(len(data))); self.end_headers()
            if body: self.wfile.write(data)
            return
        name=self.path.split('?')[0].strip('/').removesuffix('.nzb')
        if name not in ('sabnzbd','nzbget'): self.send_error(404); return
        files = ''.join(f'<file poster="fixture@example.invalid" date="1780000000" subject="&quot;{part}.wav&quot; yEnc (1/1)"><groups><group>alt.binaries.test</group></groups><segments><segment bytes="{len(article(name+"-"+part))}" number="1">{name}-{part}@fixture</segment></segments></file>' for part in payloads)
        data=f'<?xml version="1.0" encoding="UTF-8"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">{files}</nzb>'.encode()
        self.send_response(200); self.send_header('Content-Type','application/x-nzb'); self.send_header('Content-Length',str(len(data))); self.end_headers()
        if body: self.wfile.write(data)

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address=True
    daemon_threads=True

news=Server(('127.0.0.1',11900),News)
threading.Thread(target=news.serve_forever,daemon=True).start()
print('NNTP and NZB fixture ready',flush=True)
http.server.ThreadingHTTPServer(('127.0.0.1',18080),Http).serve_forever()
