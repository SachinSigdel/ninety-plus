"""Draws the app icon: a white football hitting the net, on crimson.

Writes icon.svg (the drawing), then app/ball-512.png and app/ball-180.png with macOS's sips.
Run:  python3 make_icon.py
"""
import math, subprocess

RED, WHITE = '#dc143c', '#ffffff'
CX, CY, R = 322, 262, 132  # the ball

def at(r, deg, cx=CX, cy=CY):
    a = math.radians(deg)
    return f'{cx + r * math.cos(a):.1f} {cy + r * math.sin(a):.1f}'

def arc(r, a0, a1):  # part of a circle around the ball, from angle a0 to a1 (degrees, clockwise on screen)
    return f'M {at(r, a0)} A {r} {r} 0 0 1 {at(r, a1)}'

# The net: strands running in from the left and wrapping the ball, crossed by two arcs that bulge with it.
net = [
    'M 56 64 Q 250 50 418 138', 'M 34 166 Q 130 166 196 190', 'M 28 262 L 172 262',
    'M 34 358 Q 130 358 196 334', 'M 56 460 Q 250 474 418 386',
    arc(196, 128, 232), arc(262, 143, 217),
]
# The ball's panels, kept inside a white rim so the ball reads as a whole circle: a pentagon in the middle, a seam from each corner, and a patch where each seam meets the edge.
spokes = [-90 + 72 * i for i in range(5)]
panels = ['M ' + ' L '.join(at(48, a) for a in spokes) + ' Z']
seams = []
for a in spokes:
    panels.append('M ' + ' L '.join([at(88, a), at(106, a + 19), at(150, a + 15), at(150, a - 15), at(106, a - 19)]) + ' Z')
    seams.append(f'M {at(48, a)} L {at(88, a)}')
    seams.append(f'M {at(106, a + 19)} L {at(106, a + 53)}')

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<rect width="512" height="512" fill="{RED}"/>
<g fill="none" stroke="{WHITE}" stroke-width="15" stroke-linecap="round">{''.join(f'<path d="{d}"/>' for d in net)}</g>
<clipPath id="ball"><circle cx="{CX}" cy="{CY}" r="{R - 9}"/></clipPath>
<circle cx="{CX}" cy="{CY}" r="{R}" fill="{WHITE}"/>
<g clip-path="url(#ball)">
<g fill="{RED}" stroke="{RED}" stroke-width="6" stroke-linejoin="round">{''.join(f'<path d="{d}"/>' for d in panels)}</g>
<g fill="none" stroke="{RED}" stroke-width="8" stroke-linecap="round">{''.join(f'<path d="{d}"/>' for d in seams)}</g>
</g>
</svg>
'''
open('icon.svg', 'w').write(svg)
subprocess.run(['sips', '-s', 'format', 'png', 'icon.svg', '--out', 'app/ball-512.png'], check=True, capture_output=True)
subprocess.run(['sips', '-z', '180', '180', 'app/ball-512.png', '--out', 'app/ball-180.png'], check=True, capture_output=True)
