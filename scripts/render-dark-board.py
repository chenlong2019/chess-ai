"""Build the iOS dark board materials from the original piece lettering."""
from pathlib import Path

import numpy as np
from PIL import Image


ASSETS = Path(__file__).resolve().parents[1] / "assets" / "xiangqi"
DEST = ASSETS / "dark"


def blend(first, second, factor):
    weight = np.clip(factor, 0, 1)[..., None]
    return np.asarray(first) * (1 - weight) + np.asarray(second) * weight


def stone(path):
    original = np.asarray(Image.open(path).convert("RGB"), dtype=float)
    h, w, _ = original.shape
    y, x = np.mgrid[0:h, 0:w] + 0.5
    dx, dy = x - w / 2, y - h / 2
    radius = np.hypot(dx, dy)
    light = np.clip(0.5 - (dx + dy) / 180, 0, 1)

    # Reuse only the interior calligraphy. The new rim is thinner than the old one.
    is_red = path.name.startswith("red-")
    red, green = original[:, :, 0], original[:, :, 1]
    coverage = (red - green - 8) / 142 if is_red else (210 - green) / 156
    mask = Image.fromarray((np.clip(coverage, 0, 1) * (radius < 54) * 255).astype("uint8"))
    mask = mask.resize((w + 20, h + 20), Image.Resampling.BICUBIC).crop((10, 10, w + 10, h + 10))
    ink = np.array([255, 107, 94] if is_red else [242, 242, 247])

    # Independent shadow alpha preserves transparency on any underlying square.
    shadow_distance = np.hypot(dx - 5, dy - 13) - 69
    shadow = np.exp(-np.square(np.maximum(0, shadow_distance) / 12)) * 0.62
    result = Image.new("RGBA", (w, h), (0, 0, 0))
    result.putalpha(Image.fromarray(np.rint(shadow * 255).astype("uint8")))

    def coat(rgb, alpha):
        layer = Image.fromarray(np.uint8(np.clip(np.rint(rgb), 0, 255)), "RGB").convert("RGBA")
        layer.putalpha(Image.fromarray(np.uint8(np.clip(alpha, 0, 1) * 255)))
        result.alpha_composite(layer)

    wall = blend([11, 11, 13], [36, 36, 40], light)
    coat(wall, 73 - np.hypot(dx, dy - np.clip(dy, 0, 8)))
    bevel = blend([22, 22, 25], [78, 78, 84], light)
    coat(bevel, 73 - radius)
    glow = np.maximum(0, 1 - np.hypot(dx + 27, dy + 34) / 120) ** 1.35
    face = blend([28, 28, 31], [58, 58, 64], glow)
    face = blend(face, ink, 2.7 - abs(radius - 62))
    face = blend(face, ink, np.asarray(mask, dtype=float) / 255)
    coat(face, 69.8 - radius)
    result.save(DEST / path.name, optimize=True)


def wood():
    w, h = 640, 710
    y, x = np.mgrid[0:h, 0:w]
    rng = np.random.default_rng(148)

    # Layer lengthwise fibres at three scales. Slight lateral drift breaks up
    # straight stripes while keeping the texture quiet behind the grey grid.
    def noise(cols, rows):
        field = rng.standard_normal((rows, cols)).astype("float32")
        return np.asarray(Image.fromarray(field).resize((w, h), Image.Resampling.BICUBIC))

    drift = np.rint(2.2 * np.sin(y / 165 + 0.8 * np.sin(x / 88))).astype(int)
    fibres = noise(75, 6) * 1.3 + noise(260, 16) * 0.95 + noise(450, 52) * 0.5
    grain = np.take_along_axis(fibres, np.clip(x + drift, 0, w - 1), axis=1)
    gradient = 0.18 * (x / (w - 1)) + 0.82 * (y / (h - 1))
    color = blend([35, 35, 39], [46, 46, 51], gradient) + grain[..., None]
    Image.fromarray(np.uint8(np.clip(np.rint(color), 0, 255))).save(
        DEST / "charcoal-grain.jpg", quality=93, optimize=True, subsampling=0)


if __name__ == "__main__":
    DEST.mkdir(exist_ok=True)
    for color in ("red", "black"):
        for piece in sorted(ASSETS.glob(f"{color}-*.png")):
            stone(piece)
    wood()
