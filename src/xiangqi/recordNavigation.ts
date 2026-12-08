import { moveToString } from './engine/chess-ai.js';
import type { GameRecord, RecordVariation } from './recordFormat';
import type { GridPoint } from './types';

interface VariationTarget {
  lineIndex: number;
  ply: number;
}

interface Fork {
  ply: number;
  choices: number[];
  selected: number;
  continuation: boolean;
}

export interface VariationFork {
  /** First differing move, numbered from one. */
  ply: number;
  /** There is no recorded reply here: every choice is a study continuation. */
  continuation?: boolean;
  choices: (VariationTarget & { name: string; selected: boolean; move?: {from:GridPoint;to:GridPoint} })[];
}

function forksOnLine(variations: readonly RecordVariation[], lineIndex: number, mainLength: number) {
  const childOnLine = new Map<number, number>();
  for (let child = lineIndex; child >= 0; child = variations[child].parent) {
    childOnLine.set(variations[child].parent, child);
  }

  const forks = new Map<number, Fork>();
  for (const [index, variation] of variations.entries()) {
    const { parent, start } = variation;
    const child = childOnLine.get(parent);
    // An ancestor's forks remain reachable up to and including our departure
    // from that ancestor. Its later moves belong to a different position.
    if (parent !== lineIndex && (child === undefined || start > variations[child].start)) continue;
    const ply = start + 1;
    let fork = forks.get(ply);
    if (!fork) {
      const continuation = variation.study === true && start ===
        (parent < 0 ? mainLength : variations[parent].start + variations[parent].moves.length);
      fork = { ply, choices: continuation ? [] : [parent], selected: continuation ? -1 : 0, continuation };
      forks.set(ply, fork);
    }
    if (index === child) fork.selected = fork.choices.length;
    fork.choices.push(index);
  }
  return forks;
}

// Every choice is named against the same board before the differing move.
// The parent's continuation can occur in the middle of its line, whereas
// each alternative starts here. This also works for records without labels.
export function variationForks(record: GameRecord, lineIndex: number, history: readonly { before: number[][]; after?: number[][] }[],
  finalBoard?: number[][]): VariationFork[] {
  const variations = record.variations ?? [];
  const forks = Array.from(forksOnLine(variations, lineIndex, record.moves.length).values()).sort((a, b) => a.ply - b.ply);
  return forks.map(({ ply, choices, selected, continuation }) => ({
    ply,
    ...(continuation ? {continuation: true} : {}),
    choices: choices.map((lineIndex, index) => {
      const branch = variations[lineIndex];
      const move = (branch?.moves ?? record.moves)[ply - 1 - (branch?.start ?? 0)];
      const board = history[ply - 1]?.before ?? history[ply - 2]?.after ?? finalBoard;
      // Imports validate unvisited JSON lines when the user first opens them.
      const target = { lineIndex, ply, selected: index === selected };
      if (Array.isArray(move)) {
        const [, fx, fy, tx, ty] = move;
        const piece = board?.[fy]?.[fx];
        if (piece && [fx,fy,tx,ty].every(Number.isInteger) && board?.[ty]?.[tx] !== undefined && (fx!==tx || fy!==ty)) {
          return { ...target, name: moveToString({ fx, fy, tx, ty, piece }),
            move: {from: {col:fx,row:fy}, to: {col:tx,row:ty}} };
        }
      }
      return { ...target, name: '着法无效' };
    }),
  }));
}

// On a fork, move between its continuations in book order. Away from a fork,
// seek the nearest annotated fork in that direction on the displayed line.
export function variationNeighbors(variations: readonly RecordVariation[], lineIndex: number, cursor: number, mainLength = Infinity) {
  const forks = forksOnLine(variations, lineIndex, mainLength);
  // Prefer the move just played if two successive plies both have alternatives.
  const here = forks.get(cursor) ?? forks.get(cursor + 1);
  let before: Fork | undefined, after: Fork | undefined;
  for (const fork of forks.values()) {
    if (fork === here) continue;
    if (fork.ply < cursor && (!before || fork.ply > before.ply)) before = fork;
    if (fork.ply > cursor && (!after || fork.ply < after.ply)) after = fork;
  }

  function target(fork: Fork, choice: number): VariationTarget {
    return { lineIndex: fork.choices[choice], ply: fork.ply };
  }

  // Arriving at a fork from further along the line starts at the last option,
  // so repeated 'previous' can walk back through every reply to the original.
  let previous = before ? target(before, before.choices.length - 1) : null;
  let next = after ? target(after, after.continuation ? 0 : 1) : null;
  if (here && here.selected > 0) previous = target(here, here.selected - 1);
  if (here && here.selected + 1 < here.choices.length) next = target(here, here.selected + 1);
  return { previous, next };
}
