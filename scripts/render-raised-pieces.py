"""Render the raised light pieces from the untouched classic sprites (NumPy + Pillow)."""
from pathlib import Path

import numpy as np
from PIL import Image


ASSETS = Path(__file__).resolve().parents[1] / "assets" / "xiangqi"
DEST = ASSETS / "raised"


def smoothstep(value):
    t = np.clip(value, 0, 1)
    return t * t * (3 - 2 * t)


def falloff(distance, width):
    return np.exp(-np.square(distance / width))


def raised_piece(source):
    # The classic artwork has a 72 px radius and a 14.5 px tall side wall.
    if source.size != (216, 216):
        raise ValueError("Expected a 216 x 216 classic piece")
    pixels = np.array(source.convert("RGBA"), dtype=int)
    rgb, alpha = pixels[:, :, :3], pixels[:, :, 3]
    y, x = np.mgrid[0:216, 0:216] + 0.5 - 108
    radius = np.hypot(x, y)
    base = 72 - np.hypot(x, y - np.clip(y, 0, 14.5))

    # Light from the top left. Protect the entire face, including the printed ring.
    light = (-0.63 * x - 0.7766 * y) / np.maximum(1, radius)
    rim = (12 * light * falloff(radius - 69.5, 3) + 10 * falloff(radius - 67.25, 2.1)
           - 13 * falloff(radius - 71.85, 1.55))
    rim *= smoothstep((radius - 65) / 3) * smoothstep((73.25 - radius) / 2)
    wall = (-7 + 23 * falloff(x + 44, 20) - 18 * falloff(x - 35, 26) + 9 * falloff(x - 64, 9)
            - 35 * falloff(base - 0.65, 3.1) - 10 * falloff(radius - 73.4, 2.2) + 5 * falloff(base - 6, 2.7))
    wall *= smoothstep((radius - 71.5) / 2.3)

    # One shared offset keeps differences between the original RGB channels intact.
    offset = np.rint((rim + wall) * smoothstep((alpha - 48) / 145)).astype(int)
    rgb += np.clip(offset, -rgb.min(axis=2), 255 - rgb.max(axis=2))[..., None]

    # Contact shadow under the base and a softer ellipse cast towards the lower right.
    contact = 0.54 * falloff(np.maximum(0, -base - 1), 4.55) * smoothstep((y + 0.64 * x + 27) / 83)
    u, v = x - 23, y - 26
    ellipse = np.hypot((u + v) * 0.7071, (u - v) * 0.7495)
    cast = 0.56 * smoothstep((92 - ellipse) / 46)
    shadow = 1 - (1 - 0.4 * alpha / 255) * (1 - contact) * (1 - cast)
    shadow *= smoothstep((106.5 - np.maximum(abs(x), abs(y))) / 23)

    # Keep antialiasing at the foot and fade to transparent before the sprite boundary.
    coverage = smoothstep((alpha - 106) / 146)
    target = 255 * (shadow + coverage * (1 - shadow))
    alpha[:] = np.rint(alpha + (target - alpha) * smoothstep((1.5 - base) / 1.8))
    return Image.fromarray(pixels.astype("uint8"))


if __name__ == "__main__":
    DEST.mkdir(exist_ok=True)
    for color in ("red", "black"):
        for path in sorted(ASSETS.glob(f"{color}-*.png")):
            with Image.open(path) as source:
                raised_piece(source).save(DEST / path.name, optimize=True)
