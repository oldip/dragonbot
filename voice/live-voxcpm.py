"""Offline Mandarin or Japanese rendering for a single reference. No microphone or files on the output path."""
import os, re, sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
PROJECT = ROOT / 'VoxCPM'
LANGUAGE = os.environ.pop('ASTRA_TTS_LANGUAGE', 'zh')
STYLES = {'ja': '自然な日本語で、やわらかく親しみのある声で話す。',
          'zh': '自然的标准普通话，音色清冷空灵，带些柔和的气声，语速自然，吐字清晰。'}
GREETINGS = {'ja': 'もしもし。……ふふ、待ってたよ。', 'zh': '喂，听得见吗？我在呢。'}


def graphs(model):
    import vox_graphs
    vox_graphs.install(model)
    # The encoder also gets a variable-length prefix. Only the single-patch
    # generation path has fixed shapes and is eligible for graph replay.
    encoder = model.tts_model.feat_encoder
    eager = encoder.forward
    replay = vox_graphs._replay(eager)
    def run(x, *args, **kw):
        return (replay if x.shape[1] == 1 else eager)(x, *args, **kw)
    encoder.forward = run


def start():
    if LANGUAGE not in ('zh', 'ja'):
        raise ValueError('language')
    reference = tts_runtime.setup(ROOT)
    os.chdir(PROJECT)
    sys.path.insert(0, str(PROJECT / 'src'))
    import numpy as np, soundfile as sf, torch
    if not torch.cuda.is_available():
        raise RuntimeError('gpu')
    from voxcpm import VoxCPM
    import voxcpm.model.voxcpm2 as vm
    vm.tqdm = lambda it, *a, **kw: it
    model = VoxCPM.from_pretrained(str(ROOT / 'models' / 'VoxCPM2'), device='cuda', optimize=False,
                                   load_denoiser=False, local_files_only=True)
    lm = model.tts_model
    prompt = lm.build_prompt_cache(reference_wav_path=str(reference))
    accelerated = False
    if sys.argv[2:] == ['--accelerated']:
        try:
            graphs(model)
            accelerated = True
        except (ImportError, AttributeError, RuntimeError):
            pass

    def synth(text, wave_only=False, language=LANGUAGE):
        # Both languages use the same weights and reference prompt. Keep the
        # reading rules local to this request, including the fixed greeting.
        japanese = language == 'ja'
        if not isinstance(text, str) or not 1 <= len(text) <= 110 or re.search(r'[\x00-\x1f<>\\\[\]]|https?:', text, re.I):
            raise ValueError('text')
        # Keep the caption intact. Supply the style here and pronounce
        # the name in the target language.
        comma = '、' if japanese else '，'
        words = re.sub(r'[（）()]', comma, text).strip(comma + ' ')
        words = re.sub(r'(?<![a-zA-Z])Astra(?![a-zA-Z])', 'アストラ' if japanese else '阿斯特拉', words, flags=re.I)
        if not re.search(r'[\w\u3400-\u9fff]', words):
            raise ValueError('no speech')
        # Maintain a stable cross-language identity; punctuation supplies
        # expression. No additional model call or external voice service.
        # With this reference the first seed can stretch a standalone hum.
        seeds = (2406, 1720) if re.fullmatch(r'嗯+[。！？!?…，,]*', words) else (1720, 2406)
        for seed in seeds:
            max_patches = min(144, max(28, 4 * len(words) + 18))
            audio, _, _ = lm.generate_with_prompt_cache(
                target_text='(' + STYLES[language] + ')' + words, prompt_cache=prompt,
                min_len=2, max_len=max_patches, inference_timesteps=8, cfg_value=2.,
                retry_badcase=False, seed=seed)
            samples = audio.float().cpu().numpy().squeeze()
            if int(lm.sample_rate) != 48000 or len(samples) >= int(lm.sample_rate) * .16 * max_patches:
                continue
            try:
                return dict(accelerated=accelerated, **tts_runtime.encode(samples, int(lm.sample_rate), np, sf, wave_only))
            except ValueError:
                if seed == seeds[-1]:
                    raise
        raise RuntimeError('bounded speech')
    return synth


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    tts_runtime.run_worker(start, GREETINGS[LANGUAGE], greetings=GREETINGS)
