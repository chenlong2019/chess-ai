import glyphs from './photoGlyphs.js';
import type { GridPoint } from './types';

export type PhotoPoint = { x: number; y: number };
export type PhotoRaster = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
export type RecognizedPhoto = { board: number[][]; uncertain: GridPoint[]; rotated: boolean };

// Locate an axis-aligned regular grid in the source. Count continuous dark *or*
// light lines so that text and the edges of individual discs vote less often.
function lineProfile(image: PhotoRaster, vertical: boolean) {
  const { width, height, data } = image;
  const length = vertical ? width : height;
  const cross = vertical ? height : width;
  const stride = vertical ? 4 : width * 4;
  const profile = new Float32Array(length);
  for (let a = 3; a < length - 3; a++) {
    for (let b = 2; b < cross - 2; b += 2) {
      const i = (vertical ? b * width + a : a * width + b) * 4;
      // The green channel also separates red ink on wood and ivory on dark boards.
      const mid = data[i + 1];
      const lo = mid - data[i - 3 * stride + 1],
        hi = mid - data[i + 3 * stride + 1];
      if (lo * hi > 0) profile[a] += Math.min(80, Math.abs(lo), Math.abs(hi));
    }
  }
  return profile;
}

function fitGrid(profile: Float32Array, count: number, longestStep: number) {
  const len = profile.length;
  let best = { first: 0, step: 0, score: 0 };
  const mean = profile.reduce((a, b) => a + b, 0) / len;
  for (
    let step = Math.max(10, longestStep * 0.32);
    step <= Math.min(longestStep, (len - 1) / (count - 1));
    step += 0.35
  ) {
    for (let start = 0; start <= len - 1 - (count - 1) * step; start++) {
      let sum = 0,
        supported = 0;
      for (let k = 0; k < count; k++) {
        const center = Math.round(start + k * step);
        const v = Math.max(
          profile[center],
          0.8 * (profile[center - 1] || 0),
          0.8 * (profile[center + 1] || 0),
        );
        sum += Math.sqrt(v);
        if (v > mean * 1.35) supported++;
      }
      const score = (sum * supported) / count;
      if (supported >= count - 3 && score > best.score) best = { first: start, step, score };
    }
  }
  return best;
}

function gridCorners(image: PhotoRaster): PhotoPoint[] {
  const maxStep = Math.min(image.width / 8, image.height / 9);
  const x = fitGrid(lineProfile(image, true), 9, maxStep);
  const y = fitGrid(lineProfile(image, false), 10, maxStep);
  if (!x.step || !y.step || Math.abs(Math.log(x.step / y.step)) > 0.32)
    throw Error('未能定位棋盘，请按顺序标记四角交叉点');
  return [
    { x: x.first, y: y.first },
    { x: x.first + 8 * x.step, y: y.first },
    { x: x.first + 8 * x.step, y: y.first + 9 * y.step },
    { x: x.first, y: y.first + 9 * y.step },
  ].map((p) => ({ x: p.x / (image.width - 1), y: p.y / (image.height - 1) }));
}

// Map board coordinates to a quadrilateral under perspective, including
// the disc radii outside the four outer intersections.
function projection(corners: readonly PhotoPoint[], width: number, height: number) {
  const invalid = () => Error('四角应依次为左上、右上、右下、左下的外侧交叉点');
  if (
    corners.length !== 4 ||
    corners.some(({ x, y }) => !Number.isFinite(x + y) || Math.min(x, y) < 0 || Math.max(x, y) > 1)
  )
    throw invalid();
  const points = corners.map((p) => ({ x: p.x * (width - 1), y: p.y * (height - 1) }));
  for (let i = 0; i < 4; i++) {
    const a = points[i],
      b = points[(i + 1) % 4],
      c = points[(i + 2) % 4];
    if (
      (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0 ||
      Math.hypot(b.x - a.x, b.y - a.y) < 70
    )
      throw invalid();
  }
  const [a, b, c, d] = points;
  if (a.y + b.y >= c.y + d.y || a.x + d.x >= b.x + c.x) throw invalid();
  const dx = a.x - b.x + c.x - d.x,
    dy = a.y - b.y + c.y - d.y;
  const den = (b.x - c.x) * (d.y - c.y) - (d.x - c.x) * (b.y - c.y);
  const g = (dx * (d.y - c.y) - (d.x - c.x) * dy) / den,
    h = ((b.x - c.x) * dy - dx * (b.y - c.y)) / den;
  return {
    ax: b.x * (1 + g) - a.x,
    bx: d.x * (1 + h) - a.x,
    cx: a.x,
    ay: b.y * (1 + g) - a.y,
    by: d.y * (1 + h) - a.y,
    cy: a.y,
    g,
    h,
  };
}

const SIDE = 81,
  CENTER = 40,
  STEP = 40;
const pixel = (x: number, y: number) => (y * SIDE + x) * 3;
function readCell(image: PhotoRaster, m: ReturnType<typeof projection>, col: number, row: number) {
  const patch = new Uint8Array(SIDE * SIDE * 3);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) {
      const u = (col + (x - CENTER) / STEP) / 8,
        v = (row + (y - CENTER) / STEP) / 9,
        den = 1 + m.g * u + m.h * v;
      const rx = Math.min(image.width - 1, Math.max(0, (m.ax * u + m.bx * v + m.cx) / den));
      const ry = Math.min(image.height - 1, Math.max(0, (m.ay * u + m.by * v + m.cy) / den));
      const x0 = Math.floor(rx),
        y0 = Math.floor(ry),
        dx = rx - x0,
        dy = ry - y0;
      const top = (y0 * image.width + x0) * 4,
        bottom = (Math.min(y0 + 1, image.height - 1) * image.width + x0) * 4;
      const right = x0 + 1 < image.width ? 4 : 0;
      const dst = pixel(x, y);
      for (let k = 0; k < 3; k++)
        patch[dst + k] =
          (1 - dy) * ((1 - dx) * image.data[top + k] + dx * image.data[top + right + k]) +
          dy * ((1 - dx) * image.data[bottom + k] + dx * image.data[bottom + right + k]);
    }
  return patch;
}

const radii = [11, 12, 13, 14, 15, 16, 17, 18, 19];
// Contiguous offset pairs keep the hottest loop free of allocations and iterators on Hermes.
const rings = radii.map((radius) =>
  Int16Array.from({ length: 64 }, (_, i) => {
    const angle = ((Math.floor(i / 2) + 0.5) * Math.PI) / 16;
    const distance = radius + (i % 2 ? 1.5 : -1.5);
    return pixel(Math.round(Math.cos(angle) * distance), Math.round(Math.sin(angle) * distance));
  }),
);
function circle(patch: Uint8Array, expected?: { dx: number; dy: number; radius: number }) {
  let best = { x: CENTER, y: CENTER, radius: 0, strength: 0, coverage: 0 };
  const minX = expected ? Math.max(-16, expected.dx - 6) : -16,
    maxX = expected ? Math.min(16, expected.dx + 6) : 16;
  const minY = expected ? Math.max(-18, expected.dy - 6) : -18,
    maxY = expected ? Math.min(16, expected.dy + 6) : 16;
  for (let dy = minY; dy <= maxY; dy += 2)
    for (let dx = minX; dx <= maxX; dx += 2) {
      const offset = pixel(CENTER + dx, CENTER + dy);
      for (let k = 0; k < radii.length; k++) {
        if (expected && Math.abs(radii[k] - expected.radius) > 4) continue;
        let sum = 0,
          count = 0;
        const ring = rings[k];
        for (let sample = 0; sample < ring.length; sample += 2) {
          const a = offset + ring[sample],
            b = offset + ring[sample + 1];
          const distance = Math.max(
            Math.abs(patch[a] - patch[b]),
            Math.abs(patch[a + 1] - patch[b + 1]),
            Math.abs(patch[a + 2] - patch[b + 2]),
          );
          sum += Math.min(120, distance);
          if (distance > 17) count++;
        }
        const strength =
          (sum * count) / 1024 - Math.hypot(dx - (expected?.dx || 0), dy - (expected?.dy || 0)) * 0.35;
        if (strength > best.strength)
          best = { x: CENTER + dx, y: CENTER + dy, radius: radii[k], strength, coverage: count / 32 };
      }
    }
  return best;
}

const GLYPH = 20;
function bits(n: number) {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
function shape(rows: number[]) {
  let total = 0;
  const wide = rows.map((v, y) => {
    total += bits(v);
    return v | (v << 1) | (v >>> 1) | (rows[y - 1] || 0) | (rows[y + 1] || 0);
  });
  return { rows, wide, total };
}
const templates = glyphs.map((group) =>
  group.map((s) =>
    shape(Array.from({ length: GLYPH }, (_, y) => parseInt(s.slice(y * 5, y * 5 + 5), 16))),
  ),
);
function similarity(a: ReturnType<typeof shape>, b: ReturnType<typeof shape>) {
  let exact = 0,
    near = 0;
  for (let y = 0; y < GLYPH; y++) {
    exact += bits(a.rows[y] & b.rows[y]);
    near += bits(a.rows[y] & b.wide[y]) + bits(b.rows[y] & a.wide[y]);
  }
  return (exact * 1.15 + near * 0.425) / (a.total + b.total);
}

type InkPoint = { x: number; y: number };
function normalized(points: InkPoint[], angle: number) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  const rotated = points.map((p) => {
    const x = c * p.x - s * p.y,
      y = s * p.x + c * p.y;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
    return { x, y };
  });
  const rows = Array<number>(GLYPH).fill(0);
  const sx = GLYPH / (right - left + 1),
    sy = GLYPH / (bottom - top + 1);
  for (const { x, y } of rotated) {
    const x0 = Math.max(0, Math.round((x - left) * sx)),
      x1 = Math.min(19, Math.round((x - left + 1) * sx) - 1);
    const y0 = Math.max(0, Math.round((y - top) * sy)),
      y1 = Math.min(19, Math.round((y - top + 1) * sy) - 1);
    for (let j = y0; j <= Math.max(y0, y1) && j < 20; j++)
      for (let i = x0; i <= Math.max(x0, x1) && i < 20; i++) rows[j] |= 1 << i;
  }
  return shape(rows);
}

function readGlyph(patch: Uint8Array, disc: ReturnType<typeof circle>, radiusScale: number) {
  // Cluster the colours inside the face. The border of that region normally
  // matches the piece body, even for pale characters on a dark piece.
  const radius = disc.radius * radiusScale,
    samples: { i: number; x: number; y: number; ring: boolean }[] = [];
  let light = 0,
    dark = 0,
    lo = Infinity,
    hi = -Infinity;
  for (let y = -Math.floor(radius); y <= radius; y++)
    for (let x = -Math.floor(radius); x <= radius; x++) {
      const r = x * x + y * y;
      if (r > radius * radius) continue;
      const i = pixel(disc.x + x, disc.y + y),
        lum = patch[i] * 0.25 + patch[i + 1] * 0.5 + patch[i + 2] * 0.25;
      samples.push({ i, x, y, ring: r > radius * radius * 0.68 });
      if (lum < lo) {
        lo = lum;
        dark = i;
      }
      if (lum > hi) {
        hi = lum;
        light = i;
      }
    }
  let color = [Array.from(patch.slice(dark, dark + 3)), Array.from(patch.slice(light, light + 3))];
  const groups = new Uint8Array(samples.length);
  let counts = [0, 0],
    border = [0, 0];
  for (let iter = 0; iter < 5; iter++) {
    const sums = [
      [0, 0, 0],
      [0, 0, 0],
    ];
    counts = [0, 0];
    border = [0, 0];
    for (let j = 0; j < samples.length; j++) {
      const { i, ring } = samples[j];
      let d0 = 0,
        d1 = 0;
      for (let k = 0; k < 3; k++) {
        d0 += (color[0][k] - patch[i + k]) ** 2;
        d1 += (color[1][k] - patch[i + k]) ** 2;
      }
      const g = d1 < d0 ? 1 : 0;
      groups[j] = g;
      counts[g]++;
      if (ring) border[g]++;
      for (let k = 0; k < 3; k++) sums[g][k] += patch[i + k];
    }
    if (!counts[0] || !counts[1]) return null;
    color = sums.map((v, g) => v.map((n) => n / counts[g]));
  }
  const fg = border[0] > border[1] ? 1 : 0,
    ink = color[fg],
    body = color[1 - fg];
  const sep = Math.hypot(ink[0] - body[0], ink[1] - body[1], ink[2] - body[2]);
  if (sep < 38 || counts[fg] < 12 || counts[fg] > samples.length * 0.68) return null;
  let points = samples.filter((_, j) => groups[j] === fg);
  // Engraved red and green ink can be much lighter than the black shadow of a
  // beveled edge. Pick coloured strokes when they contrast with the disc face.
  const colored = samples.filter(({ i }) => {
    const redDiff = patch[i] - patch[i + 1] - (body[0] - body[1]);
    const greenDiff =
      patch[i + 1] - Math.min(patch[i], patch[i + 2]) - (body[1] - Math.min(body[0], body[2]));
    return redDiff > 30 || greenDiff > 34;
  });
  if (colored.length > samples.length * 0.07 && colored.length < samples.length * 0.51) points = colored;
  const red = ink[0] - ink[1] > Math.max(17, (body[0] - body[1]) * 0.66) && ink[0] - ink[2] > 20;
  const scores = Array<number>(7).fill(0);
  for (const degrees of [0, 180, -12, 12, 168, 192, 90, 270]) {
    const q = normalized(points, (degrees * Math.PI) / 180);
    for (let k = 0; k < 7; k++) {
      for (const ref of templates[k + (red ? 0 : 7)]) scores[k] = Math.max(scores[k], similarity(q, ref));
    }
  }
  return { red, scores, score: Math.max(...scores) };
}

type DetectedPiece = GridPoint & { red: boolean; scores: number[]; coverage: number };
const slots = [1, 1, 2, 2, 3, 3, 4, 4, 5, 6, 6, 7, 7, 7, 7, 7];
function reachable(kind: number, file: number, rank: number) {
  if (kind === 5) return file >= 3 && file <= 5 && rank <= 2;
  if (kind === 4)
    return (rank === 1 && file === 4) || ((rank === 0 || rank === 2) && (file === 3 || file === 5));
  if (kind === 3)
    return (
      ((rank === 0 || rank === 4) && (file === 2 || file === 6)) ||
      (rank === 2 && (file === 0 || file === 4 || file === 8))
    );
  if (kind === 7) return rank >= 3 && (rank >= 5 || file % 2 === 0);
  return true;
}

// Minimum-cost bipartite assignment accounts for finite piece counts. Each
// disc also has a private "unreadable" slot; missing men are never invented.
function assignPieceKinds(pieces: DetectedPiece[], rotated: boolean) {
  const pieceCount = pieces.length,
    slotCount = slots.length + pieceCount,
    piecePotential = Array(pieceCount + 1).fill(0),
    slotPotential = Array(slotCount + 1).fill(0);
  const owner = Array<number>(slotCount + 1).fill(0),
    previousSlot = Array<number>(slotCount + 1).fill(0);
  const weights = pieces.map((piece) => {
    const ownRank = piece.red !== rotated ? 9 - piece.row : piece.row;
    return slots.map((k) => (reachable(k, piece.col, ownRank) ? piece.scores[k - 1] : 0));
  });
  for (let pieceIndex = 1; pieceIndex <= pieceCount; pieceIndex++) {
    owner[0] = pieceIndex;
    let slot = 0;
    const minCost = Array(slotCount + 1).fill(Infinity),
      visited = Array<boolean>(slotCount + 1).fill(false);
    do {
      visited[slot] = true;
      const activePiece = owner[slot];
      let adjustment = Infinity,
        nextSlot = 0;
      for (let candidate = 1; candidate <= slotCount; candidate++)
        if (!visited[candidate]) {
          const cost =
            1 -
            (weights[activePiece - 1][candidate - 1] ?? 0.5) -
            piecePotential[activePiece] -
            slotPotential[candidate];
          if (cost < minCost[candidate]) {
            minCost[candidate] = cost;
            previousSlot[candidate] = slot;
          }
          if (minCost[candidate] < adjustment) {
            adjustment = minCost[candidate];
            nextSlot = candidate;
          }
        }
      for (let candidate = 0; candidate <= slotCount; candidate++)
        if (visited[candidate]) {
          piecePotential[owner[candidate]] += adjustment;
          slotPotential[candidate] -= adjustment;
        } else minCost[candidate] -= adjustment;
      slot = nextSlot;
    } while (owner[slot] !== 0);
    do {
      const nextSlot = previousSlot[slot];
      owner[slot] = owner[nextSlot];
      slot = nextSlot;
    } while (slot !== 0);
  }
  const kinds = Array<number>(pieceCount).fill(0);
  for (let candidate = 1; candidate <= slots.length; candidate++)
    if (owner[candidate]) kinds[owner[candidate] - 1] = slots[candidate - 1];
  return {
    kinds,
    score: kinds.reduce((acc, k, pieceIndex) => acc + (k ? pieces[pieceIndex].scores[k - 1] : 0.5), 0),
  };
}

/** RGBA pixels in displayed orientation. Optional corners are outer intersections, clockwise from top left. */
export function recognizeBoardPhoto(
  image: PhotoRaster,
  corners?: readonly PhotoPoint[],
): RecognizedPhoto {
  const { width, height, data } = image;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) < 110 ||
    width * height > 2500000 ||
    data.length !== 4 * width * height
  )
    throw Error('图片过小或像素格式无效，请重新选择棋盘照片');
  const map = projection(corners ?? gridCorners(image), width, height);
  const board = Array.from({ length: 10 }, () => Array<number>(9).fill(0));
  const uncertain: GridPoint[] = [];
  const pieces: DetectedPiece[] = [];
  const cells = [];
  for (let row = 0; row < 10; row++)
    for (let col = 0; col < 9; col++) {
      const patch = readCell(image, map, col, row),
        disc = circle(patch);
      cells.push({ patch, disc, row, col });
    }
  // On a photographed set, the faces sit slightly above the intersections
  // because the men have thickness. Estimate their common offset and size
  // from the strongest complete rings, then discard unrelated board texture.
  const refs = cells
    .filter((p) => p.disc.coverage >= 0.9 && p.disc.strength > 38)
    .sort((a, b) => b.disc.strength - a.disc.strength)
    .slice(0, 12)
    .map((p) => p.disc);
  const median = (seq: number[]) => seq.sort((a, b) => a - b)[Math.floor(seq.length / 2)];
  const expected =
    refs.length >= 3
      ? {
          dx: median(refs.map((d) => d.x)) - CENTER,
          dy: median(refs.map((d) => d.y)) - CENTER,
          radius: median(refs.map((d) => d.radius)),
        }
      : undefined;
  const minimum = expected ? Math.max(24, median(refs.map((d) => d.strength)) * 0.56) : 32;
  for (const { patch, row, col, disc: initial } of cells) {
    const disc = expected ? circle(patch, expected) : initial;
    if (disc.strength < minimum || disc.coverage < 0.66) continue;
    // Some sets have two concentric rings. Compare a few concentric crops;
    // the most legible view sets the ink colour, and all agreeing views vote.
    const views = [0.62, 0.73, 0.84]
      .map((scale) => readGlyph(patch, disc, scale))
      .filter((g): g is NonNullable<typeof g> => g !== null)
      .sort((a, b) => b.score - a.score);
    const best = views[0];
    // A faint rim can still contain a clear glyph on a dark chessboard.
    const minimumGlyphScore = disc.coverage < 0.75 ? 0.74 : 0.5;
    if (!best || best.score < minimumGlyphScore) {
      if (disc.coverage > 0.78) uncertain.push({ row, col });
      continue;
    }
    const agreeing = views.filter((view) => view.red === best.red);
    const scores = best.scores.map((_, kind) => {
      const matches = agreeing.map((view) => view.scores[kind]);
      const mean = matches.reduce((sum, score) => sum + score, 0) / matches.length;
      return (Math.max(...matches) + mean) / 2;
    });
    pieces.push({ row, col, red: best.red, scores, coverage: disc.coverage });
  }
  const sides = [pieces.filter((p) => p.red), pieces.filter((p) => !p.red)];
  const fits = [false, true].map((orientation) =>
    sides.map((side) => assignPieceKinds(side, orientation)),
  );
  const total = (i: number) => fits[i][0].score + fits[i][1].score;
  const rotated = total(1) > total(0) + 0.02;
  let recognized = 0,
    strong = 0;
  sides.forEach((arm, side) =>
    arm.forEach((p, i) => {
      const k = fits[Number(rotated)][side].kinds[i];
      if (k) {
        board[p.row][p.col] = k + side * 7;
        recognized++;
      }
      const score = k ? p.scores[k - 1] : 0;
      const next = Math.max(...p.scores.filter((_, j) => j !== k - 1));
      if (p.coverage < 0.82 || score < 0.7 || score - next < 0.022)
        uncertain.push({ row: p.row, col: p.col });
      else strong++;
    }),
  );
  if (recognized < 2 || !strong) throw Error('未能辨认棋子，请拍清棋面或重新标记四角');
  if (rotated) {
    board.reverse().forEach((r) => r.reverse());
    for (const p of uncertain) {
      p.row = 9 - p.row;
      p.col = 8 - p.col;
    }
  }
  return { board, uncertain, rotated };
}
