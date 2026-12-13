from unittest import TestCase

from arena_continuity import advantage, continuation, game_summary, history_digest, positions, red_score
from nnue_teacher_v2 import play


class ContinuityTests(TestCase):
    def test_only_compare_continuations_after_the_predicted_reply(self):
        moves = ['0908', '2423', '0807', '2322', '0706']
        steps = [dict(code=m, turn='black' if i % 2 else 'red', depth=7) for i, m in enumerate(moves)]
        self.assertEqual(continuation(steps, 2), ('unknown', None))
        steps[0]['pv'] = list(moves)
        self.assertEqual(continuation(steps, 2), ('kept', '0807'))
        self.assertEqual(continuation(steps, 4, 4), ('kept', '0706'))
        steps[2]['code'] = '0809'
        self.assertEqual(continuation(steps, 2), ('changed', '0807'))
        self.assertEqual(continuation(steps, 4, 4), ('alreadyChanged', None))
        steps[2]['source'] = 'forced'
        self.assertEqual(continuation(steps, 2), ('noDecision', '0807'))
        steps[1]['code'] = '2425'
        self.assertEqual(continuation(steps, 2), ('deviation', None))
        self.assertEqual(continuation(steps, 4, 4), ('deviation', None))
        steps[0]['pv'][0] = '0919'
        with self.assertRaises(ValueError):
            continuation(steps, 2)

    def test_teacher_perspective_and_unbroken_lead(self):
        self.assertEqual(red_score({'unit': 'cp', 'value': 218}, 'black'), -218)
        self.assertEqual(red_score({'unit': 'cp', 'value': 218}, 'red'), 218)
        self.assertIsNone(red_score({'unit': 'mate', 'value': -2}, 'red'))
        self.assertIsNone(red_score({'unit': 'cp', 'value': 45, 'unusable': 'threefold'}, 'red'))
        trace = list(enumerate([-175] * 4 + [None] + [-150] * 5 + [8, 0, None] + [0] * 5, 1))
        self.assertEqual(advantage(trace, 'red'), (None, None))
        self.assertEqual(advantage(trace, 'black'), (10, 18))
        self.assertEqual(advantage(trace[:-1], 'black'), (10, None))

    def test_reject_grades_from_same_position_with_different_history(self):
        board = '000c00000/' + '000000000/' * 8 + '100050000'
        timeline = [dict(ply=1, board=board, turn='red', code='0908', depth=7)]
        game = dict(pairId='pair', red='a', players={'a': {'name': 'old'}, 'b': {'name': 'new'}},
                    prefixPlies=0, result='*', reason='ply limit', timeline=timeline)
        record = dict(setup=board, initialTurn='red', turn='black', learning=game, moves=[['red', 0, 9, 0, 8]])
        row, = positions(record)
        scores = {row['id']: {'free': {'unit': 'cp', 'value': 50}}}
        histories = {row['id']: history_digest(row)}
        self.assertEqual(len(game_summary(record, scores, histories)), 2)
        # Same board, turn and query ID, but a different non-capture clock.
        row['reversible']['moves'] = ['0908', '3031', '0809', '3130']
        histories[row['id']] = history_digest(row)
        with self.assertRaisesRegex(ValueError, 'history'):
            game_summary(record, scores, histories)

    def test_prefix_repetition_capture_and_seats(self):
        board = '000c00000/000000000/000000000/000000000/008000000/000000000/000000000/000000000/000000000/100050000'
        game = dict(pairId='pair', red='b', players={'a': {'name': 'old'}, 'b': {'name': 'new'}}, prefixPlies=2,
                    result='*', reason='ply limit', timeline=[])
        turn = 'red'
        record = dict(setup=board, initialTurn=turn, learning=game, moves=[])
        for i, m in enumerate(['0908', '2423', '0809', '2324', '0904', '2404', '4959']):
            if i >= 2:
                game['timeline'].append(dict(ply=i + 1, board=board, turn=turn, code=m, depth=4))
            coords = list(map(int, m))
            record['moves'].append([turn, *coords])
            board, turn, _ = play(board, turn, *coords)
        record['turn'] = turn
        rows = list(positions(record))
        self.assertEqual([r['quietPlies'] for r in rows], [2, 3, 4, 5, 0])
        self.assertTrue(rows[1]['repeat'])
        self.assertEqual(rows[-1]['reversible'], dict(origin=rows[-1]['board'], first='red', moves=[]))
        red, black = game_summary(record)
        self.assertEqual((red['player'], black['player']), ('new', 'old'))
        self.assertEqual(black['counts']['revisited'], 1)
        game['timeline'][2]['ply'] += 1
        with self.assertRaises(ValueError):
            list(positions(record))
