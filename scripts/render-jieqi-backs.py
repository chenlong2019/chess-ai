"""Build the covered pieces from the app's existing Xiangqi rims and shadows."""
from pathlib import Path

import numpy as np
from PIL import Image


ASSETS = Path(__file__).resolve().parents[1] / 'assets'
DEST = ASSETS / 'jieqi'


def mix(base, color, coverage):
    weight = np.clip(coverage, 0, 1)[..., None]
    return base * (1 - weight) + color * weight


def back(side, variant):
    dark, raised = variant == '-dark', variant == '-selected'
    source = ASSETS / ('xiangqi/dark' if dark else 'chess-gpt')
    name = f'{side}-pawn' + ('-selected' if raised else '')
    rgba = np.array(Image.open(source / f'{name}.png').convert('RGBA'))
    y, x = np.mgrid[:216, :216] + 0.5 - 108
    if dark:
        glow = np.maximum(0, 1 - np.hypot(x + 27, y + 34) / 120) ** 1.35
        face = [28, 28, 31] + glow[..., None] * [30, 30, 33]
        # Leave only the original side-colored ring, which starts at radius 59.3.
        coverage = 59 - np.hypot(x, y)
    else:
        # The light sprite is seen in perspective. Its raised face sits 18px higher.
        scale = 1.06 if raised else 1
        x = (x + 0.5) / scale
        y = (y + (18 if raised else 0)) / (0.93 * scale)
        grain = np.random.default_rng(16).normal(0, 1.2, x.shape)
        face = [237, 230, 218] + (grain - 0.04 * x - 0.1 * y)[..., None]
        # Cover both sides' printed rings and letters, feathering into the bevel.
        coverage = (64 - np.hypot(x, y)) / 2

    painted = mix(rgba[:, :, :3], face, coverage)
    rgba[:, :, :3] = np.clip(np.rint(painted), 0, 255).astype('uint8')
    Image.fromarray(rgba).save(DEST / f'{side}-back{variant}.png', optimize=True)


if __name__ == '__main__':
    DEST.mkdir(exist_ok=True)
    for side in ('red', 'black'):
        for variant in ('', '-selected', '-dark'):
            back(side, variant)
