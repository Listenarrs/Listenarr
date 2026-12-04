"""Serve one synthetic article on loopback; no proxying or external news access."""

import binascii
from pathlib import Path
import socketserver

payload = Path('/fixture/deluge-source.wav').read_bytes()
encoded = bytearray()
for value in payload:
    value = (value + 42) % 256
    if value in (0, 9, 10, 13, 32, 46, 61):
        encoded.extend((61, (value + 64) % 256))
    else:
        encoded.append(value)
# Split only between encoded bytes, never between an escape and its following byte.
lines = []
while encoded:
    length = min(128, len(encoded))
    if encoded[length - 1] == 61:
        length -= 1
    lines.append(bytes(encoded[:length]))
    del encoded[:length]
body = b'\r\n'.join([
    f'=ybegin line=128 size={len(payload)} name=Live client E2E.wav'.encode(),
    *lines,
    f'=yend size={len(payload)} crc32={binascii.crc32(payload):08x}'.encode(),
])
article_id = '<listenarr-e2e@fixture.invalid>'


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(60)
        self.wfile.write(b'200 Listenarr isolated fixture\r\n')
        for raw in self.rfile:
            command, _, argument = raw.decode('ascii').strip().partition(' ')
            command = command.upper()
            print(command, argument, flush=True)
            if command == 'QUIT':
                self.wfile.write(b'205 goodbye\r\n')
                break
            if command == 'CAPABILITIES':
                self.wfile.write(b'101 capabilities\r\nVERSION 2\r\nREADER\r\n.\r\n')
            elif command in ('MODE', 'AUTHINFO'):
                self.wfile.write(b'200 OK\r\n')
            elif command == 'GROUP':
                self.wfile.write(b'211 1 1 1 alt.binaries.test\r\n')
            elif command in ('BODY', 'ARTICLE', 'STAT') and argument == article_id:
                code = {'BODY': 222, 'ARTICLE': 220, 'STAT': 223}[command]
                self.wfile.write(f'{code} 1 {article_id}\r\n'.encode())
                if command != 'STAT':
                    if command == 'ARTICLE':
                        self.wfile.write(f'Message-ID: {article_id}\r\nSubject: "Live client E2E.wav" yEnc (1/1)\r\n\r\n'.encode())
                    self.wfile.write(body + b'\r\n.\r\n')
            else:
                self.wfile.write(b'430 no such article\r\n')


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


with Server(('127.0.0.1', 1119), Handler) as server:
    print('NNTP fixture ready', flush=True)
    server.serve_forever()
