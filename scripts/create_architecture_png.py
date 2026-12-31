"""Render the CloudWise architecture diagram as a dependency-free PNG."""
from pathlib import Path
import struct
import zlib

W, H = 1440, 790
BG = (247, 249, 253)
INK = (28, 43, 73)
MUTED = (105, 120, 145)
BLUE = (72, 105, 192)
GREEN = (50, 132, 105)
WHITE = (255, 255, 255)
BLUE_BG = (238, 243, 255)
GREEN_BG = (239, 250, 246)
STROKE = (220, 228, 240)
BLUE_STROKE = (109, 141, 228)
GREEN_STROKE = (91, 183, 149)

FONT = {
    'A': ('01110','10001','10001','11111','10001','10001','10001'), 'B': ('11110','10001','10001','11110','10001','10001','11110'),
    'C': ('01111','10000','10000','10000','10000','10000','01111'), 'D': ('11110','10001','10001','10001','10001','10001','11110'),
    'E': ('11111','10000','10000','11110','10000','10000','11111'), 'F': ('11111','10000','10000','11110','10000','10000','10000'),
    'G': ('01111','10000','10000','10111','10001','10001','01111'), 'H': ('10001','10001','10001','11111','10001','10001','10001'),
    'I': ('11111','00100','00100','00100','00100','00100','11111'), 'J': ('00111','00010','00010','00010','10010','10010','01100'),
    'K': ('10001','10010','10100','11000','10100','10010','10001'), 'L': ('10000','10000','10000','10000','10000','10000','11111'),
    'M': ('10001','11011','10101','10101','10001','10001','10001'), 'N': ('10001','11001','10101','10011','10001','10001','10001'),
    'O': ('01110','10001','10001','10001','10001','10001','01110'), 'P': ('11110','10001','10001','11110','10000','10000','10000'),
    'Q': ('01110','10001','10001','10001','10101','10010','01101'), 'R': ('11110','10001','10001','11110','10100','10010','10001'),
    'S': ('01111','10000','10000','01110','00001','00001','11110'), 'T': ('11111','00100','00100','00100','00100','00100','00100'),
    'U': ('10001','10001','10001','10001','10001','10001','01110'), 'V': ('10001','10001','10001','10001','10001','01010','00100'),
    'W': ('10001','10001','10001','10101','10101','10101','01010'), 'X': ('10001','10001','01010','00100','01010','10001','10001'),
    'Y': ('10001','10001','01010','00100','00100','00100','00100'), 'Z': ('11111','00001','00010','00100','01000','10000','11111'),
    '0': ('01110','10001','10011','10101','11001','10001','01110'), '1': ('00100','01100','00100','00100','00100','00100','01110'),
    '2': ('01110','10001','00001','00010','00100','01000','11111'), '3': ('11110','00001','00001','01110','00001','00001','11110'),
    '4': ('00010','00110','01010','10010','11111','00010','00010'), '5': ('11111','10000','10000','11110','00001','00001','11110'),
    '6': ('01110','10000','10000','11110','10001','10001','01110'), '7': ('11111','00001','00010','00100','01000','01000','01000'),
    '8': ('01110','10001','10001','01110','10001','10001','01110'), '9': ('01110','10001','10001','01111','00001','00001','01110'),
    '.': ('00000','00000','00000','00000','00000','00110','00110'), ':': ('00000','00110','00110','00000','00110','00110','00000'),
    '/': ('00001','00010','00010','00100','01000','01000','10000'), '-': ('00000','00000','00000','11111','00000','00000','00000'),
    '+': ('00000','00100','00100','11111','00100','00100','00000'), '·': ('00000','00000','00000','00100','00000','00000','00000'),
    '%': ('11001','11010','00100','01000','10110','00110','00000'), '(': ('00010','00100','01000','01000','01000','00100','00010'),
    ')': ('01000','00100','00010','00010','00010','00100','01000'), ',': ('00000','00000','00000','00000','00110','00110','00100'),
}

pixels = bytearray(bytes(BG) * (W * H))

def put(x, y, color):
    if 0 <= x < W and 0 <= y < H:
        pos = (y * W + x) * 3
        pixels[pos:pos + 3] = bytes(color)

def rect(x, y, w, h, fill, border=STROKE, thickness=2):
    for yy in range(y, y + h):
        start = (yy * W + x) * 3
        pixels[start:start + w * 3] = bytes(fill) * w
    for inset in range(thickness):
        for xx in range(x + inset, x + w - inset):
            put(xx, y + inset, border); put(xx, y + h - 1 - inset, border)
        for yy in range(y + inset, y + h - inset):
            put(x + inset, yy, border); put(x + w - 1 - inset, yy, border)

def line(x0, y0, x1, y1, color, thickness=3):
    dx, dy = abs(x1 - x0), -abs(y1 - y0)
    sx, sy = (1 if x0 < x1 else -1), (1 if y0 < y1 else -1)
    err = dx + dy
    while True:
        for oy in range(-thickness // 2, thickness // 2 + 1):
            for ox in range(-thickness // 2, thickness // 2 + 1): put(x0 + ox, y0 + oy, color)
        if x0 == x1 and y0 == y1: break
        twice = 2 * err
        if twice >= dy: err += dy; x0 += sx
        if twice <= dx: err += dx; y0 += sy

def arrow(x0, y0, x1, y1):
    color = (130, 149, 189)
    line(x0, y0, x1, y1, color, 3)
    for offset in range(-8, 9, 2):
        line(x1, y1, x1 - 13, y1 - 9 + offset, color, 2)

def text(value, x, y, scale, color):
    cursor = x
    for char in value.upper():
        glyph = FONT.get(char)
        if glyph:
            for row, bits in enumerate(glyph):
                for col, bit in enumerate(bits):
                    if bit == '1':
                        for sy in range(scale):
                            for sx in range(scale): put(cursor + col * scale + sx, y + row * scale + sy, color)
        cursor += 6 * scale

text('CLOUDWISE  /  TECHNICAL ARCHITECTURE', 58, 42, 5, INK)
text('PROBLEM 2  -  SERVICE-MODEL AND COST ADVISOR  -  NO BROWSER SECRETS', 60, 96, 2, MUTED)

rect(60, 205, 300, 290, WHITE)
text('CLIENT', 88, 232, 3, BLUE)
text('STUDENT / EVALUATOR', 88, 278, 2, INK)
text('WEB BROWSER', 88, 320, 2, MUTED)
text('WORKLOAD INPUTS', 88, 382, 2, MUTED)
text('SCENARIO SHARE LINKS', 88, 415, 2, MUTED)

rect(465, 158, 510, 385, BLUE_BG, BLUE_STROKE)
text('APP  -  PAAS', 493, 184, 3, BLUE)
text('NODE.JS CLOUDWISE WEB SERVICE', 493, 224, 2, INK)
text('RENDER FREE WEB SERVICE', 493, 258, 2, MUTED)
text('DEPLOYMENT TARGET', 493, 280, 2, MUTED)
rect(494, 302, 215, 195, WHITE)
text('FRONTEND', 517, 327, 3, INK)
text('HTML - CSS - JS', 517, 366, 2, MUTED)
text('ADVISOR - CHARTS', 517, 400, 2, MUTED)
text('SCENARIO VIEWS', 517, 434, 2, MUTED)
rect(731, 302, 215, 195, WHITE)
text('REST API', 754, 327, 3, INK)
text('/API/ESTIMATE', 754, 366, 2, MUTED)
text('/API/SCENARIOS', 754, 400, 2, MUTED)
text('/HEALTH', 754, 434, 2, MUTED)

rect(1080, 205, 300, 290, GREEN_BG, GREEN_STROKE)
text('DATABASE', 1108, 232, 3, GREEN)
text('SUPABASE POSTGRES', 1108, 278, 2, INK)
text('FREE PROJECT - DBAAS', 1108, 320, 1, MUTED)
text('SAVED SCENARIO JSON', 1108, 382, 2, MUTED)
text('PUBLIC SHARE SLUGS', 1108, 415, 2, MUTED)

arrow(360, 350, 453, 350); text('HTTPS', 386, 319, 2, MUTED)
arrow(975, 350, 1070, 350); text('REST', 1002, 319, 2, MUTED)

rect(60, 590, 1320, 145, WHITE)
text('DECISION LOGIC - SIMULATION ONLY', 87, 612, 3, INK)
text('FICTIONAL ABES RATES - IAAS / PAAS / SAAS COSTS - FOUR DEPLOYMENT MODELS', 87, 651, 2, MUTED)
text('70% TARGET UTILIZATION - ONE MINIMUM INSTANCE - ONE-HOUR SCALE-UP DELAY', 87, 686, 2, MUTED)

def chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data) & 0xffffffff)

raw = bytearray()
for y in range(H):
    raw.append(0)
    start = y * W * 3
    raw.extend(pixels[start:start + W * 3])
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', W, H, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')
Path(__file__).resolve().parent.parent.joinpath('public', 'architecture.png').write_bytes(png)
print('Created public/architecture.png')
