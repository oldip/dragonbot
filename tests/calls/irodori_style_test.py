"""Offline delivery checks. No model, audio hardware or third-party packages."""
import io
import json
import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
entry = root / 'voice' / 'live-irodori.py'
with patch.object(sys, 'argv', [str(entry), str(root)]):
    worker = runpy.run_path(str(entry))
delivery, style = worker['delivery'], worker['style']
read_voice_style, speech_inputs = worker['read_voice_style'], worker['speech_inputs']


class VoiceStyleTest(unittest.TestCase):
    def custom(self, **fields):
        intro = json.dumps({'style': fields}, ensure_ascii=False).encode('utf-8') + b'\n'
        stream = io.BytesIO(intro + b'{"id":1}\n')
        with patch.dict(os.environ, ASTRA_VOICE_STYLE='1'):
            config = read_voice_style(stream)
        self.assertEqual(stream.read(), b'{"id":1}\n')
        return config

    def test_no_config_preserves_old_worker_and_greeting(self):
        stream = io.BytesIO(b'{"id":1}\n')
        with patch.dict(os.environ, ASTRA_VOICE_STYLE=''):
            self.assertIsNone(read_voice_style(stream))
        self.assertEqual(stream.tell(), 0)
        self.assertEqual(speech_inputs('iro', 'おやすみ！', 'tease', None),
                         ('<soft>[tender, breathy]おやすみ。</soft>', style['warm'][1]))
        line, caption = speech_inputs('old', '聞いて！昨日うちの近くのパン屋さんでおいしいパンを買ったよ。', 'bright', None)
        self.assertIn('[soft inhalation]', line)
        self.assertEqual(caption, style['bright'][1])

    def test_reference_only_never_tags_or_rewrites_text(self):
        custom = self.custom(prompt='', dynamic=False, tones={k: '' for k in style})
        for text in ('もしもし。……ふふ、待ってたよ。', 'おやすみ！今日はもう寝ようね。明日また会えるといいね！'):
            for tone in [*style, None]:
                self.assertEqual(speech_inputs('iro', text, tone, custom), (text, None))

    def test_style_caption_stays_out_of_spoken_text(self):
        text = '待ってたよ。'
        tones = {'warm': '  はずむように ', 'bright': '  '}
        fixed = self.custom(prompt=' ゆっくり ', dynamic=False, tones=tones)
        self.assertEqual(speech_inputs('other', text, 'warm', fixed), (text, 'ゆっくり'))
        dynamic = self.custom(prompt=' ゆっくり ', dynamic=True, tones=tones)
        self.assertEqual(speech_inputs('other', text, 'warm', dynamic), (text, 'はずむように'))
        for tone in ('bright', 'quiet', 'unknown', None, []):
            self.assertEqual(speech_inputs('other', text, tone, dynamic), (text, 'ゆっくり'))
        sparse = self.custom(dynamic=True, tones=tones)
        self.assertEqual(speech_inputs('other', text, 'soft', sparse), (text, None))

    def test_invalid_setup_cannot_silently_restore_legacy_style(self):
        for invalid in ({'prompt': 4}, {'dynamic': 'false'}, {'tones': {'other': 'x'}},
                        {'tones': {'tease': None}}, {'prompt': 'あ' * 241}):
            with self.assertRaises(ValueError):
                self.custom(**invalid)
        for data in (b'', b'{"style":{}}', b'{"id":1}\n', b' ' * 32768 + b'{"style":{}}\n'):
            with patch.dict(os.environ, ASTRA_VOICE_STYLE='1'), self.assertRaises(ValueError):
                read_voice_style(io.BytesIO(data))


class DeliveryTest(unittest.TestCase):
    def test_active_worker_keeps_its_encoded_speaker_after_library_deletion(self):
        class FileCache:
            def encode(self, codec, paths, **options):
                return Path(paths[0]).read_bytes(), []

        with tempfile.TemporaryDirectory() as folder:
            wav = Path(folder) / 'sample.wav'
            wav.write_bytes(b'first')
            cache = worker['CallReference'](FileCache(), wav)
            greeting = cache.encode(None, [str(wav)], before_encode=None)
            wav.unlink()
            self.assertIs(cache.encode(None, [str(wav)]), greeting)
            wav.write_bytes(b'second')
            self.assertEqual(cache.encode(None, [str(wav)])[0], b'first')
            next_call = worker['CallReference'](FileCache(), wav)
            self.assertEqual(next_call.encode(None, [str(wav)])[0], b'second')

    def test_iro_goodnight_does_not_switch_register(self):
        for text, expected in [
            ('おやすみ、いい夢を。', 'おやすみ、いい夢を。'),
            ('お休みなさい！', 'お休みなさい。'),
            ('いい夢を!', 'いい夢を。'),
            ('おやすみ、良い夢を！！', 'おやすみ、良い夢を。'),
            ('よいゆめをみてね！', 'よいゆめをみてね。'),
            ('やった！おやすみ！また明日！', 'やった！おやすみ。また明日！'),
        ]:
            for tone in style:
                with self.subTest(text=text, tone=tone):
                    self.assertEqual(delivery('iro', text, tone), (expected, *style['warm']))

    def test_reassurance_keeps_its_caption(self):
        text = '大丈夫、私がそばにいるよ。'
        self.assertEqual(delivery('iro', text, 'soft'), (text, style['warm'][0], style['soft'][1]))

    def test_other_styles_and_references_keep_their_own_delivery(self):
        for text in ['あ、見て、流れ星！', '明日はお休みだね！', 'いい夢を見たよ！']:
            for tone in ('bright', 'tease', 'quiet', 'warm'):
                self.assertEqual(delivery('iro', text, tone), (text, *style[tone]))
        for text in ['おやすみ、いい夢を！', '安心して。']:
            for tone in style:
                self.assertEqual(delivery('other', text, tone), (text, *style[tone]))


if __name__ == '__main__':
    unittest.main()
