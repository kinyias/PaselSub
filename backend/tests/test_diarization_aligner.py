"""Unit tests for segment-to-speaker alignment and SpeakerProfile construction."""

from __future__ import annotations

import os
import sys
import unittest

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.diarization.aligner import align_segments_with_spans, pick_sample_window


class TestDiarizationAligner(unittest.TestCase):
    def test_overlap_assignment_and_canonical_order(self) -> None:
        segments = [
            {"id": "1", "startTime": 0.0, "endTime": 2.0, "text": "Xin chào"},
            {"id": "2", "startTime": 2.2, "endTime": 4.2, "text": "Chào bạn"},
            {"id": "3", "startTime": 4.5, "endTime": 6.5, "text": "Bạn khỏe không"},
        ]
        # Raw cluster IDs intentionally out of order (7 appears first, 3 appears second).
        spans = [
            {"start": 0.0, "end": 2.1, "cluster": 7},
            {"start": 2.2, "end": 4.3, "cluster": 3},
            {"start": 4.4, "end": 6.6, "cluster": 7},
        ]
        out_segs, speakers = align_segments_with_spans(segments, spans)

        self.assertEqual([s["speakerId"] for s in out_segs], ["spk_1", "spk_2", "spk_1"])
        self.assertTrue(all(not s["speakerMixed"] for s in out_segs))
        self.assertEqual(len(speakers), 2)
        self.assertEqual(speakers[0]["id"], "spk_1")
        self.assertEqual(speakers[0]["segmentCount"], 2)
        self.assertEqual(speakers[1]["id"], "spk_2")
        self.assertEqual(speakers[1]["segmentCount"], 1)

    def test_mixed_speaker_flag_threshold(self) -> None:
        segments = [
            {"id": "1", "startTime": 0.0, "endTime": 4.0, "text": "Chồng giọng"},
            {"id": "2", "startTime": 5.0, "endTime": 9.0, "text": "Ít chồng giọng"},
        ]
        spans = [
            {"start": 0.0, "end": 2.6, "cluster": 0},
            {"start": 2.6, "end": 4.0, "cluster": 1},  # 1.4 / 4.0 = 35% >= 30%
            {"start": 5.0, "end": 8.2, "cluster": 0},
            {"start": 8.2, "end": 9.0, "cluster": 1},  # 0.8 / 4.0 = 20% < 30%
        ]
        out_segs, _ = align_segments_with_spans(segments, spans)
        self.assertTrue(out_segs[0]["speakerMixed"])
        self.assertFalse(out_segs[1]["speakerMixed"])

    def test_nearest_neighbor_fallback_within_half_second(self) -> None:
        segments = [
            {"id": "1", "startTime": 1.0, "endTime": 1.4, "text": "Ừ"},
            {"id": "2", "startTime": 5.0, "endTime": 5.5, "text": "Xa quá"},
        ]
        spans = [
            {"start": 1.7, "end": 3.0, "cluster": 2},  # gap 0.3s <= 0.5s
        ]
        out_segs, speakers = align_segments_with_spans(segments, spans)
        self.assertEqual(out_segs[0]["speakerId"], "spk_1")
        self.assertIsNone(out_segs[1]["speakerId"])
        self.assertEqual(len(speakers), 1)

    def test_preserves_existing_name_locked_gender_and_voice(self) -> None:
        segments = [{"id": "1", "startTime": 0.0, "endTime": 3.0, "text": "Alo"}]
        spans = [{"start": 0.0, "end": 3.0, "cluster": 5}]
        existing = [
            {
                "id": "spk_1",
                "name": "Tổng tài",
                "gender": "nam",
                "genderConfidence": 0.99,
                "genderLocked": True,
                "voiceId": "bv:vi_male_1",
                "color": "#123456",
            }
        ]
        _, speakers = align_segments_with_spans(segments, spans, existing_speakers=existing)
        self.assertEqual(speakers[0]["name"], "Tổng tài")
        self.assertEqual(speakers[0]["gender"], "nam")
        self.assertTrue(speakers[0]["genderLocked"])
        self.assertEqual(speakers[0]["voiceId"], "bv:vi_male_1")
        self.assertEqual(speakers[0]["color"], "#123456")

    def test_pick_sample_window_prefers_clean_mid_length_clip(self) -> None:
        segs = [
            {"startTime": 0.0, "endTime": 3.0, "speakerMixed": True},
            {"startTime": 4.0, "endTime": 4.4, "speakerMixed": False},
            {"startTime": 6.0, "endTime": 9.2, "speakerMixed": False},
        ]
        s, e = pick_sample_window(segs)
        self.assertEqual((s, e), (6.0, 9.2))


if __name__ == "__main__":
    unittest.main()
