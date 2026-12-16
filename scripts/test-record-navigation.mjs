import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { recordLine } from '../src/xiangqi/recordFormat.ts';
import { variationForks, variationNeighbors } from '../src/xiangqi/recordNavigation.ts';

// The archive writes variations depth-first, so a later fork on the main
// line can appear before an earlier one (as in 全国最佳一盘棋).
const variations = [
  { parent: -1, start: 12 }, // main line's 13th ply
  { parent: -1, start: 4 },  // main line's 5th ply, alternative A
  { parent: 1, start: 5 },   // alternative A's 6th ply
  { parent: 2, start: 8 },   // a third level
  { parent: 1, start: 5 },   // another answer on A's 6th ply
  { parent: -1, start: 4 },  // main line's 5th ply, alternative B
  { parent: 5, start: 5 },   // different position from A's 6th ply
];
const at = (line, ply) => variationNeighbors(variations, line, ply);
const to = (lineIndex, ply) => ({ lineIndex, ply });

test('the nearest branch point is the position before the move, in game order', () => {
  assert.deepEqual(at(-1, 0), { previous: null, next: to(-1, 4) });
  assert.deepEqual(at(-1, 20), { previous: to(-1, 12), next: null });
  assert.deepEqual(at(-1, 9), { previous: to(-1, 4), next: to(-1, 12) });
  assert.deepEqual(variationNeighbors([], -1, 0), { previous: null, next: null });
});

test('skip the current fork and all its siblings, including immediately after the first reply', () => {
  assert.deepEqual(at(-1, 4), { previous: null, next: to(-1, 12) });
  assert.deepEqual(at(-1, 5), { previous: to(-1, 4), next: to(-1, 12) });
  assert.deepEqual(at(-1, 12), { previous: to(-1, 4), next: null });
  assert.deepEqual(at(-1, 13), { previous: to(-1, 12), next: null });
});

test('repeated jumps keep the selected path and visit every reachable ancestor and adjacent fork once', () => {
  for (const [line, expected] of [[-1,[4,12]], [0,[4,12]], [1,[4,5]], [2,[4,5,8]],
    [3,[4,5,8]], [4,[4,5]], [5,[4,5]], [6,[4,5]]]) {
    for (let cursor = 0; cursor <= 14; cursor++) {
      const previous = expected.filter(n => n < cursor).at(-1);
      const next = expected.find(n => n > cursor);
      assert.deepEqual(at(line,cursor), {
        previous: previous === undefined ? null : to(line,previous),
        next: next === undefined ? null : to(line,next),
      }, `line ${line}, cursor ${cursor}`);
    }
  }
});

test('a fork at the initial position can be reached without playing its first move', () => {
  const lines = [{parent:-1,start:0}, {parent:-1,start:0}, {parent:-1,start:7}];
  assert.deepEqual(variationNeighbors(lines,-1,0), {previous:null,next:to(-1,7)});
  assert.deepEqual(variationNeighbors(lines,-1,1), {previous:to(-1,0),next:to(-1,7)});
  assert.deepEqual(variationNeighbors(lines,1,1), {previous:to(1,0),next:null});
  assert.deepEqual(variationNeighbors(lines,1,0), {previous:null,next:null});
});

function forksFor(record, lineIndex) {
  const line = recordLine(record, lineIndex);
  const board = line.setup.split('/').map(row => Array.from(row, ch => parseInt(ch, 16)));
  const history = line.moves.map(([, x, y, tx, ty]) => {
    const before = board.map(row => row.slice());
    board[ty][tx] = board[y][x];
    board[y][x] = 0;
    return { before };
  });
  return variationForks(record, lineIndex, history);
}

function arrowMove([,fx,fy,tx,ty]) {
  return {from:{col:fx,row:fy},to:{col:tx,row:ty}};
}

const sample = {
  setup: '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321',
  moves: [['red', 7, 7, 4, 7], ['black', 7, 0, 6, 2], ['red', 7, 9, 6, 7]],
  variations: [
    { parent: -1, start: 1, moves: [['black', 0, 3, 0, 4], ['red', 1, 9, 2, 7]] },
    { parent: 0, start: 2, moves: [['red', 7, 9, 6, 7]] },
    { parent: -1, start: 1, moves: [['black', 1, 0, 2, 2]] },
    { parent: -1, start: 1, moves: [['black', 8, 3, 8, 4]] },
  ],
};

test('each choice can be entered directly and still lists the original and all siblings by their own move', () => {
  const ids = [-1, 0, 2, 3], names = ['马8进7', '卒1进1', '马2进3', '卒9进1'];
  for (const selected of ids) {
    const { ply, choices } = forksFor(sample, selected)[0];
    assert.equal(ply, 2);
    assert.deepEqual(choices, ids.map((lineIndex, i) => ({ ply, lineIndex, name: names[i], selected: lineIndex === selected,
      move: arrowMove(recordLine(sample,lineIndex).moves[ply-1]) })));
    for (const target of choices) {
      assert.equal(forksFor(sample, target.lineIndex)[0].choices.find(choice => choice.selected).name, target.name);
    }
  }
});

test('adjacent forks remain separate, and nested continuations retain the move played by their parent', () => {
  const groups = forksFor(sample, 1);
  assert.deepEqual(groups.map(g => g.ply), [2, 3]);
  assert.deepEqual(groups[0].choices.filter(c => c.selected).map(c => c.lineIndex), [0]);
  assert.deepEqual(groups[1].choices, [
    { lineIndex: 0, ply: 3, name: '马8进7', selected: false, move:{from:{col:1,row:9},to:{col:2,row:7}} },
    { lineIndex: 1, ply: 3, name: '马2进3', selected: true, move:{from:{col:7,row:9},to:{col:6,row:7}} },
  ]);
  assert.ok(!forksFor(sample, 2).some(g => g.ply === 3));
});

test('continuations beyond the original last move are playable choices without a phantom original reply', () => {
  const record = { ...sample, moves: [sample.moves[0]], variations: [
    { parent: -1, start: 1, study:true, moves:[['black',0,3,0,4]] },
    { parent: -1, start: 1, study:true, moves:[['black',1,0,2,2]] },
  ] };
  const before = record.setup.split('/').map(row=>Array.from(row,ch=>parseInt(ch,16)));
  const after = before.map(row=>row.slice());
  after[7][4] = after[7][7]; after[7][7] = 0;
  const [tail] = variationForks(record,-1,[{before,after}]);
  assert.equal(tail.continuation,true);
  assert.deepEqual(tail.choices.map(c=>[c.name,c.lineIndex,c.selected]),[['卒1进1',0,false],['马2进3',1,false]]);
  const atTail = (line,cursor) => variationNeighbors(record.variations,line,cursor,record.moves.length);
  assert.deepEqual(atTail(-1,0),{previous:null,next:to(-1,1)});
  assert.deepEqual(atTail(-1,1),{previous:null,next:null});
  assert.deepEqual(atTail(0,2),{previous:to(0,1),next:null});
  assert.deepEqual(atTail(1,2),{previous:to(1,1),next:null});
  // A lone study extension stays playable with Next, but offers no choice to jump to.
  const single = record.variations.slice(0,1);
  assert.deepEqual(variationNeighbors(single,-1,0,1),{previous:null,next:null});
  assert.deepEqual(variationNeighbors(single,0,2,1),{previous:null,next:null});
  for(const [index,branch] of record.variations.entries()) {
    assert.deepEqual(forksFor(record,index)[0].choices.find(c=>c.selected).move,arrowMove(branch.moves[0]));
  }
  const empty = {...record,moves:[],variations:[{parent:-1,start:0,study:true,moves:[sample.moves[0]]}]};
  assert.deepEqual(variationForks(empty,-1,[],before)[0].choices[0].move,arrowMove(sample.moves[0]));
});

if (process.env.CBL_SAMPLE_FILE) test('全国最佳一盘棋 exposes four independent choices on the first game’s 19th ply', async () => {
  const resolver = registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL) {
      for (const ext of ['.ts', '.js']) {
        if (existsSync(new URL(specifier + ext, context.parentURL))) return next(specifier + ext, context);
      }
    }
    return next(specifier, context);
  } });
  try {
    const { decodeCbl } = await import('../src/xiangqi/cbl.ts');
    const { games } = decodeCbl(readFileSync(process.env.CBL_SAMPLE_FILE));
    const record = JSON.parse(games[0].body);
    const ids = [-1, 5, 6, 7], names = ['兵9进1', '車2平4', '炮5平8', '兵3进1'];
    for (const selected of ids) {
      const { choices } = forksFor(record, selected).find(group => group.ply === 19);
      assert.deepEqual(choices, ids.map((lineIndex, i) => ({ lineIndex, ply: 19, name: names[i], selected: lineIndex === selected,
        move: arrowMove(recordLine(record,lineIndex).moves[18]) })));
    }
    let checked = 0;
    for (const game of games) {
      const data = JSON.parse(game.body);
      for (const [index, branch] of data.variations.entries()) {
        const ply = branch.start + 1;
        const before = forksFor(data, branch.parent).find(group => group.ply === ply).choices;
        const entered = forksFor(data, index).find(group => group.ply === ply).choices;
        assert.deepEqual(entered, before.map(choice => ({ ...choice, selected: choice.lineIndex === index })));
        assert.equal(entered.find(choice => choice.selected).name, branch.firstMoveName);
        for (const choice of entered) assert.deepEqual(choice.move, arrowMove(recordLine(data,choice.lineIndex).moves[ply-1]));
        checked++;
      }
    }
    assert.equal(checked, 42);
  } finally { resolver.deregister(); }
});
