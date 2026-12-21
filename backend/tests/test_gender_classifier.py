"""Unit tests for ECAPA-TDNN v2 gender voting, windowing, and softmax helpers."""

from __future__ import annotations

import os
import sys
import unittest

import numpy as np

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.diarization.gender_classifier import (
    DEFAULT_GENDER_THRESHOLD,
    aggregate_gender_votes,
    softmax_2d,
    split_windows,
)


class TestGenderClassifier(unittest.TestCase):
    def test_softmax_2d_sums_to_one_and_handles_large_logits(self) -> None:
        probs = softmax_2d(np.array([[1000.0, 1002.0], [-5.0, -5.0]], dtype=np.float32))
        self.assertAlmostEqual(float(probs[0].sum()), 1.0, places=6)
        self.assertGreater(float(probs[0, 1]), 0.85)
        self.assertAlmostEqual(float(probs[1, 0]), 0.5, places=6)

    def test_split_windows_respects_max_duration(self) -> None:
        wins = split_windows(0.0, 14.0, max_window_sec=6.0)
        self.assertEqual(wins, [(0.0, 6.0), (6.0, 12.0), (12.0, 14.0)])

    def test_split_windows_merges_tiny_tail(self) -> None:
        wins = split_windows(0.0, 6.3, max_window_sec=6.0)
        self.assertEqual(wins, [(0.0, 6.3)])

    def test_aggregate_votes_weighted_by_duration(self) -> None:
        # Short noisy female clip (0.5s) should be outweighed by long clean male clip (5.0s).
        res = aggregate_gender_votes(
            [(0.15, 0.85, 0.5), (0.92, 0.08, 5.0)],
            threshold=DEFAULT_GENDER_THRESHOLD,
        )
        self.assertEqual(res["gender"], "nam")
        self.assertGreater(res["confidence"], 0.80)

    def test_aggregate_votes_returns_none_below_threshold(self) -> None:
        res = aggregate_gender_votes([(0.62, 0.38, 2.0), (0.55, 0.45, 2.0)], threshold=0.70)
        self.assertIsNone(res["gender"])
        self.assertAlmostEqual(res["confidence"], 0.585, places=3)

    def test_aggregate_votes_empty(self) -> None:
        res = aggregate_gender_votes([])
        self.assertIsNone(res["gender"])
        self.assertEqual(res["confidence"], 0.0)


if __name__ == "__main__":
    unittest.main()
