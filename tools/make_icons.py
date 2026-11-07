#!/usr/bin/env python3
"""Generate the extension icons (icons/icon{16,32,48,128}.png).

Standard library only (zlib + struct, no Pillow). Draws three candlesticks
(green / red / green) on a rounded dark square with a thin orange border.
Rounded corners are antialiased by supersampling; candle rectangles are snapped
to the pixel grid so they stay crisp at 16 px.

Run from the project root:  python3 -I tools/make_icons.py
"""

import struct
import zlib
from pathlib import Path

SIZES = (16, 32, 48, 128)
SUPERSAMPLE = 4  # samples per axis per pixel

BG = (0x17, 0x18, 0x1E)  # dark square
BORDER = (0xF7, 0xA6, 0x00)  # orange
GREEN = (0x20, 0xB2, 0x6C)
RED = (0xEF, 0x45, 0x4A)

# Per candle: colour, wick (top, bottom) and body (top, bottom) as fractions of the icon height.
# An up-trend read left to right: green, small red pull-back, green.
CANDLES = (
    (GREEN, (0.44, 0.82), (0.52, 0.74)),
    (RED, (0.30, 0.70), (0.38, 0.60)),
    (GREEN, (0.16, 0.58), (0.24, 0.48)),
)


def inside_rounded_rect(x, y, x0, y0, x1, y1, r):
    """True if point (x, y) lies inside the rounded rectangle [x0, x1] x [y0, y1] with radius r."""
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)  # nearest point on the inner (corner-centre) rectangle
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def candle_rects(size):
    """Pixel-snapped (x0, y0, x1, y1, colour) rectangles for wicks and bodies (end-exclusive)."""
    body_w = max(2, round(size * 0.15))
    wick_w = max(1, round(size * 0.045))
    if (body_w - wick_w) % 2:  # keep the wick exactly centred on the body
        body_w += 1
    gap = max(1, round(size * 0.08))
    total = 3 * body_w + 2 * gap
    left = (size - total) // 2
    rects = []
    for i, (colour, (wt, wb), (bt, bb)) in enumerate(CANDLES):
        bx = left + i * (body_w + gap)
        wx = bx + (body_w - wick_w) // 2
        rects.append((wx, round(size * wt), wx + wick_w, round(size * wb), colour))
        rects.append((bx, round(size * bt), bx + body_w, round(size * bb), colour))
    return rects


def render(size):
    """Returns RGBA rows (list of bytearrays) for one icon size."""
    border_w = max(1, round(size / 26))
    radius = size * 0.22
    inner_radius = max(0.0, radius - border_w)
    candles = candle_rects(size)
    step = 1.0 / SUPERSAMPLE
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            # Candles are pixel-aligned: a covered pixel is solid candle colour.
            colour = next((c for (x0, y0, x1, y1, c) in candles if x0 <= px < x1 and y0 <= py < y1), None)
            if colour is not None:
                row += bytes((*colour, 255))
                continue
            # Otherwise supersample the rounded square (background + border ring).
            acc = [0.0, 0.0, 0.0]
            hits = 0
            for sy in range(SUPERSAMPLE):
                y = py + (sy + 0.5) * step
                for sx in range(SUPERSAMPLE):
                    x = px + (sx + 0.5) * step
                    if not inside_rounded_rect(x, y, 0, 0, size, size, radius):
                        continue
                    inner = inside_rounded_rect(
                        x, y, border_w, border_w, size - border_w, size - border_w, inner_radius
                    )
                    c = BG if inner else BORDER
                    acc[0] += c[0]
                    acc[1] += c[1]
                    acc[2] += c[2]
                    hits += 1
            if hits == 0:
                row += b"\x00\x00\x00\x00"
            else:
                alpha = round(255 * hits / (SUPERSAMPLE * SUPERSAMPLE))
                row += bytes((round(acc[0] / hits), round(acc[1] / hits), round(acc[2] / hits), alpha))
        rows.append(row)
    return rows


def png_chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def encode_png(size, rows):
    """8-bit RGBA, non-interlaced, filter type 0 on every scanline."""
    raw = b"".join(b"\x00" + bytes(r) for r in rows)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", zlib.compress(raw, 9))
        + png_chunk(b"IEND", b"")
    )


def main():
    out_dir = Path(__file__).resolve().parent.parent / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = out_dir / f"icon{size}.png"
        path.write_bytes(encode_png(size, render(size)))
        print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    main()
