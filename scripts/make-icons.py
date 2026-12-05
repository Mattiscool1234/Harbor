#!/usr/bin/env python3
"""Draw Harbor's app icons without extra libraries."""
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "public" / "icons"


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, size: int, pixels: bytes) -> None:
    raw = b"".join(b"\x00" + pixels[y * size * 4 : (y + 1) * size * 4] for y in range(size))
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def draw(size: int, pad: float) -> bytes:
    pixels = bytearray(size * size * 4)
    cx = cy = (size - 1) / 2
    radius = size * (0.5 - pad)
    ring = size * 0.28
    for y in range(size):
        for x in range(size):
            dx = x - cx
            dy = y - cy
            dist = (dx * dx + dy * dy) ** 0.5
            # rounded-square mask
            inset = size * pad
            ax = abs(dx)
            ay = abs(dy)
            corner = size * 0.22
            inside = True
            if ax > size / 2 - inset or ay > size / 2 - inset:
                inside = False
            else:
                ox = ax - (size / 2 - inset - corner)
                oy = ay - (size / 2 - inset - corner)
                if ox > 0 and oy > 0 and (ox * ox + oy * oy) ** 0.5 > corner:
                    inside = False
            if not inside:
                continue
            i = (y * size + x) * 4
            if dist < ring:
                # play triangle in the amber disc
                # triangle pointing right, centered
                nx = dx / size
                ny = dy / size
                in_tri = nx > -0.06 and abs(ny) < (0.16 - nx) * 0.95 and nx < 0.16
                if in_tri:
                    pixels[i : i + 4] = bytes((16, 14, 10, 255))
                else:
                    pixels[i : i + 4] = bytes((255, 159, 10, 255))
            else:
                pixels[i : i + 4] = bytes((0, 0, 0, 255))
    return bytes(pixels)


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    write_png(ROOT / "icon-192.png", 192, draw(192, 0.0))
    write_png(ROOT / "icon-512.png", 512, draw(512, 0.0))
    write_png(ROOT / "apple-touch-icon.png", 180, draw(180, 0.0))
    write_png(ROOT / "icon-maskable-512.png", 512, draw(512, 0.16))
    print("icons written")


if __name__ == "__main__":
    main()
