"""Regression checks for independent cameras and waiting-track logic."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from live_camera import CameraCapacityError, CameraReleasedError, LiveCameraPool, WaitingPedestrians


class LiveFeaturesTest(unittest.TestCase):
    def test_cameras_have_distinct_tracker_state(self):
        pool = LiveCameraPool(Path("detector.pt"), capacity=2)
        first = pool.get("camera-one")
        second = pool.get("camera-two")
        self.assertIsNot(first, second)
        self.assertIs(first, pool.get("camera-one"))
        self.assertIs(second, pool.get("camera-two"))
        with self.assertRaises(CameraCapacityError):
            pool.get("camera-three")

    def test_stopped_client_frees_slot_and_late_frame_cannot_reclaim_it(self):
        pool = LiveCameraPool(Path("detector.pt"), capacity=1)
        pool.get("camera-one")
        pool.release("camera-one")
        with self.assertRaises(CameraReleasedError):
            pool.get("camera-one")
        second = pool.get("camera-two")
        pool.release("camera-one")
        self.assertIs(second, pool.get("camera-two"))

    def test_waiting_requires_continuous_stationary_track(self):
        waiting = WaitingPedestrians()
        for time in (0, .5, 1, 1.5):
            self.assertEqual(waiting.update(time, [("north", 17, (0, 0))]), {})
        self.assertEqual(waiting.update(2, [("north", 17, (.2, .2))]), {"north": [17]})
        self.assertEqual(waiting.update(2.5, [("north", 17, (2, 0))]), {})
        self.assertEqual(waiting.update(3, []), {})
        self.assertEqual(waiting.update(4, [("north", 17, (2, 0))]), {})

    def test_passing_track_does_not_request_walk(self):
        waiting = WaitingPedestrians()
        for i in range(12):
            self.assertEqual(waiting.update(i / 4, [("north", 3, (i / 2, 0))]), {})


if __name__ == "__main__":
    unittest.main()
