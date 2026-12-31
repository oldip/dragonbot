"""Offline voice worker for a single reference. Stdout is a private protocol pipe, never a log."""
from pathlib import Path
from dataclasses import replace
import sys, os, json, io, time, contextlib, base64, subprocess, re, gc

root=Path(sys.argv[1]).resolve()
project=root/'Irodori-TTS'
ffmpeg=os.environ.get('ASTRA_FFMPEG','')
protocol=sys.stdout.buffer
captions=json.loads(Path(__file__).with_name('style-presets.json').read_text(encoding='utf-8'))['ja']['tones']
legacy_tags={
    'quiet': 'gentle, breathy',
    'warm': 'tender, breathy',
    'tease': 'playful, teasing',
    'bright': 'cheerful, smiling tone',
    'soft': 'gentle, reassuring',
}
style={tone:(tag,captions[tone]) for tone,tag in legacy_tags.items()}

goodnight=re.compile(r'お(?:やす|休)み(?=なさい|なよ|[ねよっー～〜]|[^\w]|$)|(?:いい|良い|よい)(?:夢|ゆめ)(?:を(?=[^\w]|$)|を?(?:見て|みて))')

def delivery(voice_id,text,tone):
    """Keep Iro's breathy timbre across all three Japanese speech routes."""
    tag,how=style.get(tone,style['quiet'])
    if voice_id=='iro':
        # Both the reassurance tag and a short exclamatory goodnight can
        # shift this reference into a different register. Captions stay intact.
        if goodnight.search(text):
            # Leave exclamations in other sentences alone.
            text=re.sub(r'[^。!?！？]+[!！]+',
                        lambda m:m[0].rstrip('!！')+'。' if goodnight.search(m[0]) else m[0],text)
            tag,how=style['warm']
        elif tone=='soft':
            tag=style['warm'][0]  # Keep the reassuring style caption.
    return text,tag,how

def read_voice_style(stream):
    """Old workers start with a greeting and have no setup packet."""
    if os.environ.pop('ASTRA_VOICE_STYLE', '') != '1':
        return None
    line = stream.readline(32768)
    if not line.endswith(b'\n'):
        raise ValueError('style')
    packet = json.loads(line)
    config = packet.get('style') if isinstance(packet, dict) else None
    if not isinstance(config, dict):
        raise ValueError('style')
    prompt = config.get('prompt', '')
    dynamic = config.get('dynamic', False)
    tones = config.get('tones', {})
    if (not isinstance(prompt, str) or len(prompt) > 240 or not isinstance(dynamic, bool)
            or not isinstance(tones, dict)
            or any(k not in style or not isinstance(v, str) or len(v) > 160 for k, v in tones.items())):
        raise ValueError('style')
    return prompt.strip(), {k: v.strip() for k, v in tones.items()} if dynamic else {}


def speech_inputs(voice_id, text, tone, custom):
    if custom is not None:
        # Only the caption controls delivery. Even an empty custom style must
        # bypass the old breath cues, inline tags and Iro's goodnight rewrite.
        prompt, tones = custom
        caption = tones.get(tone) if isinstance(tone, str) else None
        return text, caption or prompt or None
    text, tag, how = delivery(voice_id, text, tone)
    words = re.sub(r'([？。！!?])(?=.{8,})', r'\1[soft inhalation]', text, count=1) if len(text) >= 24 else text
    return f'<soft>[{tag}]{words}</soft>', how


def emit(**values):
    protocol.write(json.dumps(values,ensure_ascii=True,separators=(',',':')).encode('ascii')+b'\n')
    protocol.flush()

class CallReference:
    """Keep the verified speaker in this worker until hangup, without a second WAV."""
    def __init__(self, cache, path):
        self.cache = cache
        self.path = str(path)
        self.encoded = None

    def encode(self, codec, wav_paths, **options):
        # Irodori normally stats the source file even on cache hits. All
        # utterances in one worker use the same reference and encoder settings.
        if wav_paths != [self.path]:
            return self.cache.encode(codec, wav_paths, **options)
        if self.encoded is None:
            self.encoded = self.cache.encode(codec, wav_paths, **options)
        return self.encoded

CUDA_OOM = re.compile(r'cuda(?: (?:driver )?error)?:?\s+out of memory|cuda_error_out_of_memory|'
                      r'(?:cublas|cudnn)_status_alloc_failed', re.I)
GRAPH_ERROR = re.compile(r'cuda[ _]?graph|graph (?:capture|replay|launch)|captur(?:e|ing)', re.I)


class IrodoriRuntime:
    """One speaker, with at most one retry per downgrade in this worker."""

    def __init__(self, cuda, load, accelerated):
        self.cuda = cuda
        self.load = load
        self.graph_ok = accelerated
        self.low_vram = False
        self.model = None

    def synthesize(self, request):
        while True:
            use_graph = False
            try:
                if self.model is None:
                    self.model = self.load(self.low_vram)
                # Only a failed attempt disables graphs for this worker.
                use_graph = self.graph_ok
                req = replace(request, rf_cuda_graph=use_graph)
                return self.model.synthesize(req, log_fn=None), use_graph
            except RuntimeError as exc:
                oom = isinstance(exc, self.cuda.OutOfMemoryError) or CUDA_OOM.search(str(exc))
                if use_graph and (oom or GRAPH_ERROR.search(str(exc))):
                    self.graph_ok = False
                elif oom and not self.low_vram:
                    self.graph_ok = False
                    self.low_vram = True
                else:
                    raise

            # Leave the exception handler before releasing memory: its
            # traceback can still hold the failed load or a captured graph.
            if self.low_vram and self.model is not None:
                self.model.unload()
                self.model = None
            gc.collect()
            self.cuda.empty_cache()


def start():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    ref=tts_runtime.setup(root)
    custom=read_voice_style(sys.stdin.buffer)
    os.chdir(project)
    sys.path.insert(0,str(project))
    import numpy as np, soundfile as sf, torch
    if not torch.cuda.is_available():raise RuntimeError('gpu')
    from irodori_tts import audio_io
    def read_wav(path):
        samples,rate=sf.read(path,dtype='float32',always_2d=True)
        return torch.from_numpy(samples.T.copy()),rate
    audio_io.load_audio=read_wav
    from irodori_tts.inference_runtime import InferenceRuntime,RuntimeKey,SamplingRequest,download_hf_checkpoint
    from irodori_tts import reference,codec
    reference.load_audio=codec.load_audio=read_wav
    key = RuntimeKey(checkpoint=str(download_hf_checkpoint('Aratako/Irodori-TTS-v5-Small')),
                     model_device='cuda', codec_device='cuda', model_precision='bf16', codec_precision='fp32')
    speaker = None

    def load(low_vram):
        nonlocal speaker
        model = InferenceRuntime.from_key(replace(key, low_vram=low_vram))
        if not model.watermarker.ready:
            raise RuntimeError('watermark')
        if hasattr(model, '_reference_wavs'):
            # The CPU reference survives a reload, including if the voice
            # has since been removed from the library during the call.
            if speaker is None:
                speaker = CallReference(model._reference_wavs, ref)
            model._reference_wavs = speaker
        return model

    runtime = IrodoriRuntime(torch.cuda, load, sys.argv[2:] == ['--accelerated'] and torch.version.hip is None)

    def synth(text,tone,wave_only=False):
        if not isinstance(text,str) or not 1<=len(text)<=110 or re.search(r'[\[\]<>\\\x00-\x1f]',text):raise ValueError('text')
        line,how=speech_inputs(ref.stem,text,tone,custom)
        req=SamplingRequest(text=line,style_caption=how,ref_wav=str(ref),num_steps=40,
                            duration_scale=0.95,seed=2406,max_seconds=23.0)
        result, accelerated = runtime.synthesize(req)
        samples=result.audios[0].detach().cpu().float().numpy().squeeze()
        sr=int(result.sample_rate)
        if samples.ndim!=1 or sr!=48000 or not sr*.23<len(samples)<=sr*24 or not np.all(np.isfinite(samples)):
            raise ValueError('audio')
        peak=np.max(np.abs(samples))
        if peak<.003:raise ValueError('silent')
        samples=samples*min(.78/peak,1.25)
        wav=io.BytesIO()
        sf.write(wav,samples,sr,format='WAV',subtype='PCM_16')
        payload=wav.getvalue()
        fmt='wav'
        if not wave_only and ffmpeg and Path(ffmpeg).is_file():
            try:
                # Keep 48 kHz. No caller media enters the encoder.
                p=subprocess.run([ffmpeg,'-hide_banner','-loglevel','error','-nostdin','-i','pipe:0',
                    '-map_metadata','-1','-f','mp3','-c:a','libmp3lame','-b:a','160k','pipe:1'],
                    input=payload,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=3,
                    creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                if p.returncode==0 and len(p.stdout)>1000:
                    payload=p.stdout;fmt='mp3'
            except (OSError,subprocess.TimeoutExpired):pass
        return dict(accelerated=accelerated,sound=base64.b64encode(payload).decode('ascii'),fmt=fmt,duration=round(1000*len(samples)/sr))
    return synth

def run():
    t=time.monotonic()
    synth=start()
    warm=synth('もしもし。……ふふ、待ってたよ。','warm',wave_only=os.environ.get('ASTRA_WAVE_GREETING')=='1')
    emit(type='ready',**warm,ms=round((time.monotonic()-t)*1000))
    for line in sys.stdin.buffer:
        if len(line)>2500:break
        try:
            job=json.loads(line)
            if job.get('stop'):return
            t=time.monotonic()
            audio=synth(job.get('text'),job.get('tone'))
            emit(type='reply',id=job['id'],**audio,ms=round((time.monotonic()-t)*1000))
        except Exception as exc:
            emit(type='error',kind=type(exc).__name__)
if __name__=='__main__':
    with open(os.devnull,'w') as quiet, contextlib.redirect_stdout(quiet),contextlib.redirect_stderr(quiet):
        try:run()
        except Exception as exc:
            emit(type='fatal',kind=type(exc).__name__)
            sys.exit(1)
