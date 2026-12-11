"""Regenerate on-device bitmap references from the project sprites and these OFL-1.1 fonts.

Noto Sans SC and Noto Serif SC: https://github.com/notofonts/noto-cjk
Iansui (芫荽): https://github.com/ButTaiwan/iansui
Font license: https://openfontlicense.org/open-font-license-official-text/
Pass the three local font paths in the above order. Only rendered glyphs are bundled.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
LABELS = ("車车俥", "馬马傌", "相", "仕", "帥帅", "炮", "兵",
          "車车", "馬马", "象", "士", "將将", "砲炮包", "卒")
KINDS = ("rook", "horse", "elephant", "advisor", "king", "cannon", "pawn")


def encode(image):
    cropped = image.crop(image.getbbox()).resize((20, 20), Image.Resampling.LANCZOS)
    return "".join(f"{sum(1 << i for i, on in enumerate(row) if on):05x}"
                   for row in np.asarray(cropped) >= 90)


def sprite(kind, color, dark):
    directory = ROOT / "assets/xiangqi"
    if dark:
        directory /= "dark"
    rgb = np.array(Image.open(directory / f"{color}-{kind}.png").convert("RGB")).astype(float)
    y, x = np.mgrid[0:216, 0:216]
    if dark:
        ink = (rgb[:, :, 0] > 130) & (rgb.mean(axis=2) > 75)
    elif color == "red":
        ink = rgb[:, :, 0] - rgb[:, :, 1] > 65
    else:
        ink = rgb.mean(axis=2) < 110
    ink &= (x - 108) ** 2 + (y - 108) ** 2 < 54 ** 2
    return encode(Image.fromarray(ink.astype("uint8") * 255))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fonts", type=Path, nargs="+", help="Local paths to the three open fonts")
    refs = [[] for _ in LABELS]
    for path in parser.parse_args().fonts:
        font = ImageFont.truetype(str(path), 90)
        for idx, labels in enumerate(LABELS):
            for glyph in labels:
                image = Image.new("L", (130, 140))
                ImageDraw.Draw(image).text((5, 0), glyph, 255, font=font)
                text = encode(image)
                if text not in refs[idx]:
                    refs[idx].append(text)
    for idx, group in enumerate(refs):
        for dark in (False, True):
            group.append(sprite(KINDS[idx % 7], "red" if idx < 7 else "black", dark))
    output = ("// 20×20 glyphs from the project sprites and Noto Sans SC, Noto Serif SC, Iansui (OFL-1.1).\n"
              "// Font sources and regeneration: scripts/build-photo-glyphs.py.\nexport default ")
    (ROOT / "src/xiangqi/photoGlyphs.js").write_bytes((output + json.dumps(refs, indent=2) + ";\n").encode())
