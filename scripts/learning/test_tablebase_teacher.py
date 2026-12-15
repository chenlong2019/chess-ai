"""Independent, offline tests of the optional five-piece teacher workflow."""
from argparse import Namespace
from contextlib import nullcontext, redirect_stdout
import hashlib
from io import StringIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import tablebase_teacher as tb
import tablebase_practice as practice


BOARD = '0008c0000/000000000/100000000/000000000/000000000/000000000/000000000/000400000/000500000/000000000'


def sample(moves=(), origin=BOARD, first='red'):
    board, turn = origin, first
    for code in moves:
        board, turn, captured = tb.play(board, turn, *map(int, code))
        assert not captured
    row = dict(board=board, turn=turn, quietPlies=len(moves), source='match', material='RA-R',
               reversible=dict(origin=origin, first=first, moves=list(moves)), reason='unresolved')
    row['id'] = hashlib.sha256(tb.key(row).encode('ascii')).hexdigest()
    return row


def line(move='0242', value=100, unit='cp'):
    return dict(move=move, pv=[move], unit=unit, value=value, nodes=6, depth=2)


class TablebaseTeacherTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.args = Namespace(teacher=Path(__file__), nodes=[8, 16], jobs=1, input=self.root/'roots.json',
                              hints=self.root/'hints.json', out=self.root/'report.json', controls=None)
        self.commands = []

    def run_teacher(self, rows, moves=()):
        tb.write(self.args.input, rows)
        replies = iter(moves)

        def search(proc, command, network):
            self.assertEqual(network, tb.NETWORK)
            self.commands.append(command)
            move = next(replies)
            return [f'info depth 2 score cp 100 nodes 6 pv {move}', f'bestmove {move}']

        with patch.object(tb, 'new_teacher', return_value=nullcontext(None)), \
                patch.object(tb, 'search_lines', side_effect=search), redirect_stdout(StringIO()):
            tb.run(self.args)
        return tb.read_json(self.args.out)

    def test_only_candidate_moves_are_published_and_reused(self):
        row = sample()
        report = self.run_teacher([row, dict(row, reason='absent'), dict(row, reason='history')], ['a8e8']*2)
        self.assertEqual(report['summary']['skipped'], 2)
        self.assertEqual(report['summary']['counts'], {'stable': 1})
        self.assertEqual(report['config']['perspective'], 'sideToMove')
        self.assertEqual(report['inputSha256'], tb.sha(self.args.input))
        self.assertEqual(report['results'][0]['scores'][1], line())
        hints = tb.read_json(self.args.hints)
        self.assertEqual(set(hints), {'config', 'hints'})
        self.assertEqual(hints['hints'], {tb.key(row): '0242'})
        self.assertEqual(self.run_teacher([row])['results'], report['results'])
        self.assertEqual(len(self.commands), 2)
        with self.assertRaisesRegex(ValueError, 'ID does not match'):
            self.run_teacher([dict(row, id='0'*64)])
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.run_teacher([row, row])
        cache = next((self.root/'teacher-cache').glob('*/*.json'))
        tb.write(cache, {**tb.read_json(cache), 'config': {}})
        with self.assertRaisesRegex(ValueError, 'Incompatible'):
            self.run_teacher([row])

    def test_disagreement_is_rechecked_from_parent_but_never_published(self):
        report = self.run_teacher([sample()], ['a8e8', 'a8b8']*2)
        result = report['results'][0]
        self.assertEqual(result['status'], 'differentMoves')
        self.assertEqual([v['move'] for v in result['comparison']], ['0242', '0212'])
        self.assertEqual([c.split('\n')[-1] for c in self.commands],
                         ['go nodes 8', 'go nodes 16', 'go nodes 16 searchmoves a8e8', 'go nodes 16 searchmoves a8b8'])
        self.assertEqual(len({c.split('\n')[0] for c in self.commands}), 1)
        self.assertEqual(tb.read_json(self.args.hints)['hints'], {})

    def test_incomplete_unstable_and_returning_moves_are_excluded(self):
        for bad in [line(unit='mate'), line(value=-1), line(value=0)]:
            self.assertEqual(tb.decision(sample(), [line(), bad]), 'differentEvaluations')
        self.assertEqual(tb.decision(sample(), [line(value=0)]*2), 'stable')
        self.assertEqual(tb.decision(sample(), [line(), {'unusable': 'noBestmove'}]), 'noBestmove')
        loop = ['0203', '3020', '0302', '2030']
        self.assertEqual(tb.decision(sample(loop[:3]), [line('2030')]*2), 'returningMove')
        self.assertEqual(tb.decision(sample(), [dict(line('0203'), pv=loop*2)]*2), 'threefoldOnTeacherPV')
        self.assertEqual(self.run_teacher([sample(loop)])['results'][0]['status'], 'unsafeHistory')
        self.assertEqual(self.commands, [])

    def test_clock_and_reversible_suffix_are_verified(self):
        row = sample()
        for invalid in [dict(row, quietPlies=60), dict(row, quietPlies=2), dict(row, turn='black'),
                        dict(row, board=BOARD.replace('c', 'd')), dict(row, board=BOARD.replace('8', '0'))]:
            with self.assertRaises(ValueError):
                tb.key(invalid)
        with patch.object(tb, 'history', return_value={(BOARD, 'red'): 1}):
            self.assertEqual(tb.review(self.args.teacher, {}, dict(row, quietPlies=59), self.root)['status'], 'unsafeHistory')
        with self.assertRaises(ValueError):
            self.run_teacher([dict(row, reversible=dict(row['reversible'], moves=['0001']))])

    def test_control_comparison_grades_the_move_and_does_not_publish(self):
        proof = dict(complete=True, outcome=1, moves={'0242': 0, '0212': 1})
        pack = {'proofs': {'r'+BOARD: proof}}
        self.args.controls = self.root/'pack.json'
        tb.write(self.args.controls, pack)
        with self.assertRaisesRegex(ValueError, 'cannot publish'):
            self.run_teacher([])
        self.args.hints = None
        self.assertNotIn('moves', tb.controls(pack)[0][0])
        result = self.run_teacher([], ['a8e8']*2)
        self.assertEqual(result['results'][0]['grade'], {'target': 1, 'achieved': 0, 'preserved': False})
        self.assertEqual(result['summary']['controls']['total'],
                         dict(positions=1, usable=1, preserved=0, stable=1, stablePreserved=0))
        self.assertFalse((self.root/'hints.json').exists())
        with self.assertRaisesRegex(ValueError, 'Illegal'):
            tb.grade({'scores': [line('0200')]}, proof)
        self.assertIsNone(tb.grade({'scores': [{'unusable': 'noBestmove'}]}, proof)['preserved'])

    def test_teacher_report_cannot_overwrite_its_sources_or_published_moves(self):
        tb.write(self.args.input, [sample()])
        original = self.args.input.read_bytes()
        for changes in [dict(out=self.args.input), dict(hints=self.args.input), dict(hints=self.args.out)]:
            with self.assertRaisesRegex(ValueError, 'Separate'):
                tb.run(Namespace(**{**vars(self.args), **changes}))
        self.assertEqual(original, self.args.input.read_bytes())

    def test_practice_evaluates_only_requested_moves_and_separates_audit_files(self):
        args = Namespace(teacher=Path(__file__), nodes=[8, 16], jobs=1, input=self.root/'moves.json',
                         report=self.root/'audit.json', out=self.root/'estimates.json')
        source = dict(version=1, sha256='a'*64, positions=[dict(id='r'+BOARD, moves=['0242', '0212', '0203'])])
        tb.write(args.input, source)
        scores = [line(), line(value=93), line('0212'), line('0212', -20), line('0203'), {'unusable': 'noBestmove'}]
        with patch.object(practice, 'score_move', side_effect=scores) as score, redirect_stdout(StringIO()):
            practice.run(args)
            practice.run(args)  # cached by configuration, parent and move
            self.assertEqual([c.args[2:] for c in score.call_args_list],
                             [(b, m) for m in source['positions'][0]['moves'] for b in (8, 16)])
            for call in score.call_args_list:
                self.assertEqual(call.args[1]['board'], BOARD)
                self.assertEqual(call.args[1]['reversible']['moves'], [])
        result = tb.read_json(args.out)
        self.assertEqual(set(result), {'sha256', 'config', 'estimates'})
        self.assertEqual(result['estimates'], {'r'+BOARD: {'0242': ['cp', 100, 93]}})
        self.assertEqual(tb.read_json(args.report)['summary']['counts'],
                         {'stable': 1, 'differentEvaluations': 1, 'noBestmove': 1})
        with self.assertRaisesRegex(ValueError, 'Separate'):
            practice.run(Namespace(**{**vars(args), 'out': args.input}))
        self.assertEqual(tb.read_json(args.input), source)

    def test_practice_rejects_malformed_candidates_and_mismatched_moves(self):
        source = dict(version=1, sha256='a'*64)
        for moves in [['0001'], ['0242']*2, ['0249x'], ['9999']]:
            with self.assertRaises(ValueError):
                list(practice.candidates(dict(source, positions=[dict(id='r'+BOARD, moves=moves)])))
        task = next(practice.candidates(dict(source, positions=[dict(id='r'+BOARD, moves=['0242'])])))
        with patch.object(practice, 'score_move', return_value=line('0212')):
            with self.assertRaisesRegex(ValueError, 'requested move'):
                practice.assess(self.args.teacher, tb.configuration(self.args), self.root, *task)


if __name__ == '__main__':
    unittest.main()
