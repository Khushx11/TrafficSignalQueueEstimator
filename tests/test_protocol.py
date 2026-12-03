import unittest

from traffic_queue.evaluation import score, subgroup_scores, validate_split
from traffic_queue.geometry import Lane, lane_at, project


class GeometryTests(unittest.TestCase):
    def test_adjacent_lanes(self):
        left = Lane("left", ((0, 0), (2, 0), (2, 10), (0, 10)), (1, 0), (0, 1), 10)
        right = Lane("right", ((2, 0), (4, 0), (4, 10), (2, 10)), (3, 0), (0, 1), 10)
        self.assertEqual(lane_at([left, right], (1.9, 3)).id, "left")
        self.assertEqual(lane_at([left, right], (2.1, 3)).id, "right")
        self.assertEqual(right.distance((3, 5)), 5)

    def test_project(self):
        matrix = ((2, 0, 4), (0, 2, 6), (0, 0, 2))
        self.assertEqual(project((1, 2), matrix), (3, 5))


class EvaluationTests(unittest.TestCase):
    def test_uncertainty_and_bounds_remain_in_denominator(self):
        rows = [
            dict(reference=4, state="estimate", count=3, confidence=0.9),
            dict(reference=5, state="lower_bound", count=6, confidence=0.8),
            dict(reference=7, state="uncertain", count=None, confidence=0),
            dict(reference=None, state="estimate", count=10, confidence=1),
        ]
        result = score(rows)
        self.assertEqual(result["coverage"], 1 / 3)
        self.assertEqual(result["mae"], 1)
        self.assertEqual(result["bias"], -1)
        self.assertEqual(result["invalid_lower_bounds"], 1)

    def test_rejects_shared_intersection(self):
        records = [
            dict(intersection="A", camera="1", split="development"),
            dict(intersection="A", camera="2", split="test"),
        ]
        with self.assertRaises(ValueError):
            validate_split(records)

    def test_unverified_phase_stays_separate(self):
        evidence = dict(reference=2, state="estimate", count=1, confidence=1)
        groups = subgroup_scores([dict(evidence, phase=None), dict(evidence, phase="red")], "phase")
        self.assertEqual(list(groups), ["(unknown)", "red"])


class RealHoldoutTests(unittest.TestCase):
    def test_same_video_cannot_cross_sites(self):
        from traffic_queue.evaluation import validate_real_holdout

        dev = dict(intersection="A", recording="a", split="development", video_sha256="1" * 64)
        test = dict(intersection="B", recording="b", split="test", video_sha256="2" * 64,
                    reference=2, queue_tail_visible=True, annotation_source="reviewed video")
        validate_real_holdout([dev, test], [test])
        duplicate = dict(test, video_sha256=dev["video_sha256"])
        with self.assertRaisesRegex(ValueError, "same video"):
            validate_real_holdout([dev, duplicate], [duplicate])
        occluded = dict(test, queue_tail_visible=False)
        with self.assertRaisesRegex(ValueError, "full queue visibility"):
            validate_real_holdout([dev, occluded], [occluded])
