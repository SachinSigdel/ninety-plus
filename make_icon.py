"""Draws the app icon: a clock ring run past full time, with a plus sign."""
import math, struct, zlib
BG, RING, AMBER = (20, 19, 31), (244, 240, 230), (255, 185, 56)
def colour(x, y):
    dx, dy = x - .5, y - .5
    r = math.hypot(dx, dy); a = math.degrees(math.atan2(dx, -dy)) % 360
    if .29 <= r <= .37: return AMBER if a < 62 else RING
    if (abs(dx) < .038 and abs(dy) < .15) or (abs(dy) < .038 and abs(dx) < .15): return AMBER
    return BG
def png(n, path, s=3):
    rows = b''
    for j in range(n):
        rows += b'\0'
        for i in range(n):
            px = [colour((i + (u + .5) / s) / n, (j + (v + .5) / s) / n) for u in range(s) for v in range(s)]
            rows += bytes(sum(c[k] for c in px) // len(px) for k in range(3))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(rows, 9)) + ch(b'IEND', b''))
png(180, 'app/icon-180.png'); png(512, 'app/icon-512.png')
