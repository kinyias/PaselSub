"""Unit tests for per-segment / per-speaker TTS voice resolution."""

from __future__ import annotations

import os
import sys
import unittest

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from service.voice_resolve import is_vieneu_voice, resolve_segment_voice


class TestVoiceResolution(unittest.TestCase):
    def setUp(self) -> None:
        self.speakers = {
            "spk_1": {"id": "spk_1", "gender": "nam", "voiceId": "vieneu:Minh Quân"},
            "spk_2": {"id": "spk_2", "gender": "nữ", "voiceId": None},
            "spk_3": {"id": "spk_3", "gender": None, "voiceId": None},
        }

    def test_priority_order(self) -> None:
        # 1. Explicit segment voice overrides everything.
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_1", "voiceId": "edge:vi-VN-NamMinhNeural"},
                self.speakers,
                speaker_voice_map={"spk_1": "bv:override"},
                default_male_voice="bv:male_def",
                default_voice="bv:fallback",
            ),
            "edge:vi-VN-NamMinhNeural",
        )
        # 2. Pipeline speaker_voice_map overrides speaker profile voice.
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_1"},
                self.speakers,
                speaker_voice_map={"spk_1": "bv:override"},
                default_male_voice="bv:male_def",
                default_voice="bv:fallback",
            ),
            "bv:override",
        )
        # 3. Speaker profile voice overrides gender default.
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_1"},
                self.speakers,
                default_male_voice="bv:male_def",
                default_voice="bv:fallback",
            ),
            "vieneu:Minh Quân",
        )
        # 4. Gender default used when speaker has no explicit voice.
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_2"},
                self.speakers,
                default_female_voice="bv:vi_female_huong",
                default_voice="bv:fallback",
            ),
            "bv:vi_female_huong",
        )
        # 5. Fallback used when gender unknown and no voice assigned.
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_3"},
                self.speakers,
                default_male_voice="bv:male_def",
                default_female_voice="bv:female_def",
                default_voice="bv:fallback",
            ),
            "bv:fallback",
        )

    def test_single_mode_ignores_speaker_assignment(self) -> None:
        self.assertEqual(
            resolve_segment_voice(
                {"speakerId": "spk_1"},
                self.speakers,
                default_male_voice="bv:male_def",
                default_voice="bv:single_def",
                use_speaker_mode=False,
            ),
            "bv:single_def",
        )

    def test_is_vieneu_voice(self) -> None:
        self.assertTrue(is_vieneu_voice("vieneu:Ngọc Huyền"))
        self.assertTrue(is_vieneu_voice("VIENEU:Minh Quân"))
        self.assertFalse(is_vieneu_voice("bv:vi_female_huong"))


if __name__ == "__main__":
    unittest.main()
