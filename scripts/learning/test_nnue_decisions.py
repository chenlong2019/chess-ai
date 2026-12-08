from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from nnue_decisions import assess, code_uci, diagnostics, history, history_risk, matched_loss, move_uci, teacher_line


class DecisionTests(TestCase):
    def test_uci_rank_ten_convert_and_reject_bounds_truncation(self):
        self.assertEqual(move_uci("0010"), "a10b10")
        self.assertEqual(code_uci("a10b10"), "0010")
        info = ["info depth 8 score cp 55 nodes 4212 pv a10b10",
                "info depth 9 score cp 190 lowerbound nodes 61000 pv a10b10",
                "info depth 10 score mate 7 nodes 65536 pv a10b10",
                "bestmove a10b10"]
        x = teacher_line(info,65536,"a10b10")
        self.assertEqual((x["depth"],x["unit"],x["value"]), (8,"cp",55))
        self.assertIn("unusable",teacher_line(info[:-1]+["bestmove a10a9"],65536))
        self.assertIn("unusable",teacher_line(info[1:],65536))
        self.assertIn("unusable",teacher_line(info,65536,"a10a9"))

    def test_forced_candidates_share_parent_score_and_distinct_denominators(self):
        choices={"classical":{"move":"0010"}, "nnue":{"move":"0001"}}
        best = {"move":"0010","unit":"cp","value":599}
        forced = {"0010":{"unit":"cp","value":-130}, "0001":{"unit":"cp","value":35}}
        result=assess(choices,{"free":best,"forced":forced})
        self.assertEqual(result["teacherFirst"],{"classical":True,"nnue":False})
        self.assertEqual(result["nnueMinusClassicalCp"],165)
        self.assertEqual(result["lossToBestReviewedCp"],{"classical":165,"nnue":0})
        forced["0010"]={"unit":"mate","value":-5}
        result=assess(choices,{"free":best,"forced":forced})
        self.assertEqual(result["mateOutcomePreference"],"nnue")
        self.assertNotIn("lossToBestReviewedCp",result)
        forced["0001"]["unusable"]="threefoldOnTeacherPV"
        self.assertEqual(assess(choices,{"free":best,"forced":forced})["pairState"],"unusable")

    def test_history_is_verified_and_repeated_root_excluded(self):
        b="000c00000/000000000/000000000/000000000/008000000/000000000/000000000/000000000/000000000/100050000"
        row={"id":"root","board":b,"turn":"red","quietPlies":4,
             "reversible":{"origin":b,"first":"red","moves":["0908","2423","0809","2324"]}}
        self.assertEqual(history_risk(row,[]),"repeatedPositionInRootHistory")
        with self.assertRaisesRegex(ValueError,"does not match"):
            history({**row,"quietPlies":3})

    def test_previous_and_current_network_share_the_same_teacher_best(self):
        choices={"classical":{"move":"0010"}, "nnue":{"move":"0001"}}
        forced={k:{"unit":"cp","value":v} for k,v in (("0010",31),("0001",-60),("0020",130),("0030",140))}
        audit={"free":{"move":"0030","unit":"cp","value":48},"forced":forced}
        self.assertEqual(matched_loss(choices,"0020",audit),{"classical":109,"previousNnue":10,"currentNnue":200})
        forced["0020"]["unit"]="mate"
        self.assertIsNone(matched_loss(choices,"0020",audit))

    def test_child_static_scores_are_converted_to_black_parent_perspective(self):
        pos="000c00000/000000000/000000000/000000000/008000000/000000000/000000000/000000000/000000000/100050000"
        choices={"classical":{"move":"2423"},"nnue":{"move":"2425"}}
        with patch("nnue_decisions.subprocess.check_output", return_value="0 48 71\n0 -13 -14\n"), \
             patch("nnue_decisions.search", return_value={}):
            info=diagnostics(SimpleNamespace(engine="dummy",model="dummy",ms=5000),
                             {"board":pos,"turn":"black"},choices)
        self.assertEqual(info["childStaticParentView"],{"2423":{"classical":-48,"nnue":-71},
                                                       "2425":{"classical":13,"nnue":14}})
