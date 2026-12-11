"""Exercise the offline photo reader using the project's actual chessmen. Run with Python + Pillow and Node 22.6+."""
import json
from pathlib import Path
import random
import subprocess
import unittest

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
KINDS = ["rook", "horse", "elephant", "advisor", "king", "cannon", "pawn"]
PIECES = [(0, 3, 12), (3, 6, 14), (4, 4, 7), (5, 1, 8), (5, 5, 2), (9, 4, 5)]
WIDTH, HEIGHT, PAD, STEP = 430, 480, 35, 45
CORNERS = [
    {"x": (PAD + col * STEP) / (WIDTH - 1), "y": (PAD + row * STEP) / (HEIGHT - 1)}
    for row, col in [(0, 0), (0, 8), (9, 8), (9, 0)]
]


def paint(pieces=PIECES, dark=False):
    directory = ROOT / "assets/xiangqi"
    image = Image.new("RGBA", (WIDTH, HEIGHT), "#c9a876" if not dark else "#322e2e")
    ink = "#58432e" if not dark else "#aaa195"
    grid = ImageDraw.Draw(image)
    for col in range(9):
        x = PAD + col * STEP
        grid.line((x, PAD, x, PAD + 9 * STEP), fill=ink, width=2)
    for row in range(10):
        y = PAD + row * STEP
        grid.line((PAD, y, PAD + 8 * STEP, y), fill=ink, width=2)
    if dark:
        directory /= "dark"
    for row, col, piece in pieces:
        side = "red" if piece <= 7 else "black"
        name = KINDS[(piece - 1) % 7]
        with Image.open(directory / f"{side}-{name}.png") as sprite:
            resized = sprite.convert("RGBA").resize((39, 39), Image.Resampling.LANCZOS)
        image.alpha_composite(resized, (PAD + col * STEP - 19, PAD + row * STEP - 19))
    return image


def recognize(image, corners=None):
    # Feed the public API the same RGBA bytes produced by the mobile and web decoders.
    reader = """
      import fs from 'node:fs';
      import { recognizeBoardPhoto } from './src/xiangqi/photoRecognition.ts';
      const [width, height, corners] = JSON.parse(process.argv[1]);
      try {
        console.log(JSON.stringify(recognizeBoardPhoto({ width, height, data: fs.readFileSync(0) }, corners ?? undefined)));
      } catch (error) {
        console.log(JSON.stringify({ error: error.message }));
      }
    """
    result = subprocess.run(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", reader,
         json.dumps([*image.size, corners])],
        cwd=ROOT, input=image.tobytes(), capture_output=True, check=True,
    )
    return json.loads(result.stdout)


class BoardPhotoTests(unittest.TestCase):
    def assert_pieces(self, result):
        self.assertNotIn("error", result)
        cells = [(r, c, p) for r, row in enumerate(result["board"]) for c, p in enumerate(row) if p]
        self.assertEqual(cells, PIECES)

    def test_partial_position(self):
        result = recognize(paint())
        self.assert_pieces(result)
        self.assertFalse(result["rotated"])

    def test_rotated_dark_with_corners(self):
        result = recognize(paint(dark=True).transpose(Image.Transpose.ROTATE_180))
        self.assert_pieces(result)
        self.assertTrue(result["rotated"])
        self.assertTrue(result["uncertain"])
        self.assertTrue(all(result["board"][p["row"]][p["col"]] for p in result["uncertain"]))
        self.assert_pieces(recognize(paint(dark=True), CORNERS))

    def test_perspective_with_four_marked_intersections(self):
        # X'=(X+26)/(1+kY), Y'=(Y+20)/(1+kY). Pillow needs the inverse map.
        k = 0.00036
        size = (460, HEIGHT)
        photo = paint().transform(
            size, Image.Transform.PERSPECTIVE,
            (1 - 20 * k, 26 * k, -26, 0, 1, -20, 0, -k), Image.Resampling.BILINEAR,
        )
        corners = []
        for corner in CORNERS:
            x, y = corner["x"] * (WIDTH - 1), corner["y"] * (HEIGHT - 1)
            corners.append({"x": (x + 26) / (1 + k * y) / (size[0] - 1),
                            "y": (y + 20) / (1 + k * y) / (size[1] - 1)})
        self.assert_pieces(recognize(photo, corners))

    def test_empty_and_invalid_corners(self):
        self.assertIn("error", recognize(paint([])))
        self.assertIn("error", recognize(Image.new("RGBA", (WIDTH, HEIGHT))))
        self.assertIn("error", recognize(paint(), [CORNERS[0]] * 4))
        self.assertIn("error", recognize(paint(), CORNERS[2:] + CORNERS[:2]))
        noise = Image.frombytes("RGB", (WIDTH, HEIGHT), random.Random(42).randbytes(WIDTH * HEIGHT * 3))
        self.assertIn("error", recognize(noise.convert("RGBA"), CORNERS))


if __name__ == "__main__":
    unittest.main()
