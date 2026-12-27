"""Draws the app icon: a football in the colours of Nepal's flag (crimson, blue, white), with the flag's moon and sun.

The ball is a real one: a sphere divided into 12 pentagons and 20 hexagons, seen slightly from above.
Run:  python3 make_icon.py
"""
import itertools, math, struct, zlib

CRIMSON, BLUE, WHITE, SEAM = (220, 20, 60), (0, 56, 147), (250, 248, 244), (14, 28, 84)
R = 0.37  # ball radius as a share of the icon

def unit(v):
    n = math.sqrt(sum(c * c for c in v))
    return tuple(c / n for c in v)

PHI = (1 + 5 ** 0.5) / 2
raw = [p for a in (1, -1) for b in (PHI, -PHI) for p in ((0, a, b), (a, b, 0), (b, 0, a))]
edge = lambda p, q: abs(math.dist(p, q) - 2) < 1e-9
PENTAGONS = [unit(p) for p in raw]  # pentagon centres: the 12 corners of an icosahedron
HEXAGONS = [unit(tuple(sum(c) for c in zip(a, b, c))) for a, b, c in itertools.combinations(raw, 3) if edge(a, b) and edge(b, c) and edge(a, c)]

def turn(p, ax, ay):  # tilt the ball so one pentagon sits just off centre
    x, y, z = p
    y, z = y * math.cos(ax) - z * math.sin(ax), y * math.sin(ax) + z * math.cos(ax)
    x, z = x * math.cos(ay) + z * math.sin(ay), -x * math.sin(ay) + z * math.cos(ay)
    return x, y, z

# Turn the ball so two neighbouring pentagons face the viewer, one above the other, as the moon and sun sit on the flag.
dot = lambda p, q: sum(a * b for a, b in zip(p, q))
cross = lambda p, q: (p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0])
top = PENTAGONS[0]
bottom = next(q for q in PENTAGONS if abs(dot(top, q) - 1 / 5 ** 0.5) < 1e-9)
zaxis = unit(tuple(a + b for a, b in zip(top, bottom)))
down = tuple(b - a for a, b in zip(top, bottom))
yaxis = unit(tuple(d - dot(down, zaxis) * z for d, z in zip(down, zaxis)))
xaxis = cross(yaxis, zaxis)
place = lambda p: turn((dot(p, xaxis), dot(p, yaxis), dot(p, zaxis)), 0.05, 0.16)
MOON, SUN = place(top), place(bottom)
PENTAGONS = [place(p) for p in PENTAGONS]
HEXAGONS = [place(p) for p in HEXAGONS]

def local(p, c):
    """Where p lies on the ball's surface relative to centre c: (right, up) in radians."""
    right = unit(tuple(x - dot((1, 0, 0), c) * k for x, k in zip((1, 0, 0), c)))
    up = unit(tuple(x - dot((0, -1, 0), c) * k for x, k in zip((0, -1, 0), c)))
    d = tuple(a - dot(p, c) * k for a, k in zip(p, c))
    n = math.sqrt(dot(d, d)) or 1
    a = math.acos(max(-1.0, min(1.0, dot(p, c))))
    return a * dot(d, right) / n, a * dot(d, up) / n

def emblem(p):
    """True where the flag's white crescent moon (upper pentagon) or sun (lower pentagon) is painted."""
    u, v = local(p, MOON)
    if math.hypot(u, v + 0.03) < 0.19 and math.hypot(u, v - 0.075) > 0.165: return True  # horns up
    u, v = local(p, SUN)
    r = math.hypot(u, v)
    if r < 0.21:
        ray = abs((math.atan2(v, u) * 12 / (2 * math.pi)) % 1 - 0.5) * 2  # 0 at a ray's tip, 1 between rays
        return r < 0.115 + 0.085 * (1 - ray)
    return False

LIGHT = unit((-0.45, -0.6, 0.7))

def colour(x, y):
    dx, dy = (x - 0.5) / R, (y - 0.52) / R
    rr = dx * dx + dy * dy
    if rr > 1:
        # a soft shadow on the ground under the ball
        sx, sy = (x - 0.5) / (R * 0.9), (y - 0.52 - R * 0.98) / (R * 0.16)
        k = max(0.0, 1 - (sx * sx + sy * sy)) * 0.28
        return tuple(int(c * (1 - k)) for c in CRIMSON)
    p = (dx, dy, math.sqrt(1 - rr))
    ang = lambda c: math.acos(max(-1.0, min(1.0, p[0] * c[0] + p[1] * c[1] + p[2] * c[2])))
    # each panel is the area nearest its centre; pentagons are the smaller panels, so their distance counts for more
    best = sorted([(ang(c) * 1.18, BLUE) for c in PENTAGONS] + [(ang(c), WHITE) for c in HEXAGONS])
    base = SEAM if best[1][0] - best[0][0] < 0.022 else best[0][1]
    if base == BLUE and emblem(p): base = WHITE
    shade = 0.62 + 0.38 * max(0.0, sum(a * b for a, b in zip(p, LIGHT)))
    if rr > 0.955: base, shade = SEAM, 1  # outline
    return tuple(min(255, int(c * shade)) for c in base)

def png(n, path, s):
    rows = b''
    for j in range(n):
        rows += b'\0'
        for i in range(n):
            px = [colour((i + (u + .5) / s) / n, (j + (v + .5) / s) / n) for u in range(s) for v in range(s)]
            rows += bytes(sum(c[k] for c in px) // len(px) for k in range(3))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(rows, 9)) + ch(b'IEND', b''))

if __name__ == '__main__':
    png(180, 'app/ball-180.png', 3)
    png(512, 'app/ball-512.png', 2)
