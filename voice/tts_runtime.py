"""Shared offline model environment for call-scoped TTS workers."""
from pathlib import Path
import hashlib
import os
import re


def setup(root):
    voice_id = os.environ.pop("ASTRA_REFERENCE_ID", "iro")
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,30}", voice_id):
        raise RuntimeError("Invalid local reference identifier.")
    private_dir = os.environ.pop("ASTRA_REFERENCE_DIR", "")
    directory = root / "references"
    if os.environ.pop("ASTRA_BUNDLED_REFERENCE", "") == "1":
        if voice_id not in ("iro", "whale") or private_dir:
            raise RuntimeError("Invalid bundled reference.")
        directory = Path(__file__).resolve().parents[1] / "assets" / "voices"
    elif private_dir:
        directory = Path(private_dir)
        if (not re.fullmatch(r"u[0-9a-f]{24}", voice_id) or not directory.is_absolute()
                or directory.name != "references" or directory.resolve() != directory):
            raise RuntimeError("Invalid local reference directory.")
    reference = directory / (voice_id + ".wav")
    expected = os.environ.pop("ASTRA_REFERENCE_SHA256", "")
    if (not expected or reference.resolve() != reference or not reference.is_file()
            or reference.stat().st_size > 32 * 1024 * 1024
            or hashlib.sha256(reference.read_bytes()).hexdigest() != expected):
        raise RuntimeError("Reference audio changed. Check local/config.json.")
    for key in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "PYTHONPATH"):
        os.environ.pop(key, None)
    cache = root / "cache"
    os.environ.update(
        HF_HOME=str(cache / "hf"), TORCH_HOME=str(cache / "torch"),
        HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1", DO_NOT_TRACK="1",
        HF_HUB_DISABLE_IMPLICIT_TOKEN="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
        GRADIO_ANALYTICS_ENABLED="False", MODELSCOPE_CACHE=str(cache / "modelscope"),
        XDG_CACHE_HOME=str(cache), TOKENIZERS_PARALLELISM="false", PYTHONUTF8="1",
        TORCHINDUCTOR_CACHE_DIR=str(cache / "inductor"), NUMBA_CACHE_DIR=str(cache / "numba"),
        MPLCONFIGDIR=str(cache / "mpl"), OMP_NUM_THREADS="5", OPENBLAS_NUM_THREADS="1",
    )
    extra = root / "bin" / "ffmpeg"
    if extra.is_dir():
        os.environ["PATH"] = str(extra) + os.pathsep + os.environ.get("PATH", "")
    return reference


def encode(samples, sr, np, sf, wave_only=False):
    import base64, io, subprocess
    ffmpeg = os.environ.get("ASTRA_FFMPEG", "")
    if samples.ndim != 1 or sr not in (24000, 48000) or not .23 * sr < len(samples) < 24 * sr or not np.isfinite(samples).all():
        raise ValueError('audio')
    peak = float(np.max(np.abs(samples)))
    if peak < .003:
        raise ValueError('silent')
    # Drop long empty lead-ins only. Keep the initial breath and every pause
    # inside the sentence. Preserve the original pitch and tempo.
    rise = int(np.argmax(np.abs(samples) >= peak * .005))
    samples = samples[max(0, rise - int(.09 * sr)):]
    if len(samples) < .23 * sr:
        raise ValueError('empty')
    samples = samples * min(.76 / peak, 4.)
    out = io.BytesIO()
    sf.write(out, samples, sr, format='WAV', subtype='PCM_16')
    buf, fmt = out.getvalue(), 'wav'
    if not wave_only and ffmpeg and Path(ffmpeg).is_file():
        try:
            p = subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-i', 'pipe:0', '-map_metadata', '-1',
                                '-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '160k', 'pipe:1'],
                               input=buf, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               timeout=3, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            if p.returncode == 0 and len(p.stdout) > 1000:
                buf, fmt = p.stdout, 'mp3'
        except (OSError, subprocess.TimeoutExpired):
            pass
    return dict(sound=base64.b64encode(buf).decode('ascii'), fmt=fmt, duration=round(1000 * len(samples) / sr))


def _requests(pipe, streaming):
    """One stdin reader. Keep GPU work on the thread that initialized the model."""
    import json

    def jobs():
        for line in pipe:
            if len(line) > 2500:
                return
            job = json.loads(line)
            if job.get('stop'):
                return
            yield job

    source = jobs()
    for first in source:
        if streaming and first.get('stream'):
            break
        yield first, None
    else:
        return

    # A borrowed worker can return to whole clips after a streaming call.
    # Node sends the next job only after the prior terminal response.
    from queue import Queue
    from threading import Event, Thread
    pending = Queue(maxsize=1)

    def read():
        active = None
        try:
            from itertools import chain
            for job in chain((first,), source):
                if 'cancel' in job:
                    if active and job['cancel'] == active[0]:
                        active[1].set()
                    continue
                cancel = Event() if job.get('stream') else None
                active = (job['id'], cancel) if cancel else None
                pending.put((job, cancel))
        finally:
            if active:
                active[1].set()
            pending.put(None)

    Thread(target=read, daemon=True).start()
    while (item := pending.get()) is not None:
        yield item


def run_worker(start, greeting, *, streaming=False, tones=False, greetings=None):
    """Serve a fixed WAV greeting and local utterances on the private pipe."""
    import contextlib, json, sys, time
    pipe = sys.stdout.buffer

    def send(event, **fields):
        data = json.dumps(dict(type=event, **fields), ensure_ascii=True, separators=(',', ':'))
        pipe.write(data.encode('ascii') + b'\n')
        pipe.flush()

    with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        try:
            started = time.monotonic()
            synth = start()
            audio = synth(greeting, wave_only=os.environ.get('ASTRA_WAVE_GREETING') == '1')
            if streaming:
                audio['streaming'] = True
            send('ready', **audio, ms=round((time.monotonic() - started) * 1000))
            for job, cancel in _requests(sys.stdin.buffer, streaming):
                try:
                    # Delivery belongs to one utterance, including on a worker
                    # borrowed from QQ. The fixed greeting has no prior tone.
                    delivery = {'tone': job.get('tone')} if tones else {}
                    if cancel is not None:
                        def emit(index, pcm):
                            send('pcm', id=job['id'], index=index, pcm=pcm)
                        samples = synth(job.get('text'), emit=emit, cancelled=cancel.is_set, **delivery)
                        if cancel.is_set():
                            send('cancelled', id=job['id'])
                        else:
                            send('done', id=job['id'], samples=samples)
                        continue
                    started = time.monotonic()
                    text = job.get('text')
                    if greetings and 'language' in job:
                        language = job['language']
                        if language not in greetings:
                            raise ValueError('language')
                        delivery['language'] = language
                        if job.get('greeting') is True:
                            text = greetings[language]
                            delivery['wave_only'] = True
                    audio = synth(text, **delivery)
                    send('reply', id=job['id'], **audio, ms=round((time.monotonic() - started) * 1000))
                except Exception as exc:
                    # Reject this utterance without losing the warmed model.
                    send('error', id=job.get('id'), kind=type(exc).__name__)
        except Exception as exc:
            send('fatal', kind=type(exc).__name__)
            sys.exit(1)
