import base64
import hashlib
import io
import json
import os
import sys
import wave
from functools import lru_cache

provider, runtime_path, model_path = sys.argv[1:]
sys.path.insert(0, runtime_path)


def write_result(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


@lru_cache(maxsize=1)
def load_piper():
    from piper import PiperVoice

    # eSpeak's Windows bridge uses narrow paths. Resolve the bundled data from
    # the worker's own directory so a Unicode installation path still works.
    os.chdir(runtime_path)
    return PiperVoice.load(model_path, espeak_data_dir="piper/espeak-ng-data")


def synthesize_piper(text):
    voice = load_piper()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav_file:
        voice.synthesize_wav(text, wav_file)
    return output.getvalue()


@lru_cache(maxsize=1)
def load_silero():
    import torch

    torch.set_num_threads(2)
    with open(model_path, "rb") as model_file:
        expected = "04cc9b1d08ce38bcaa9d02c488d80d3e6806d17f7eaa7c95982f36a3cbf50b2e"
        if hashlib.file_digest(model_file, "sha256").hexdigest() != expected:
            raise ValueError("Файл голоса Silero не совпадает с проверенной моделью.")
        model_file.seek(0)
        model = torch.package.PackageImporter(model_file).load_pickle("tts_models", "model")
    model.to(torch.device("cpu"))
    return model


def synthesize_silero(text, speaker):
    import numpy as np

    model = load_silero()
    audio = model.apply_tts(text=text, speaker=speaker, sample_rate=48000)
    samples = np.clip(audio.detach().cpu().numpy(), -1.0, 1.0)
    pcm = (samples * 32767.0).astype(np.int16).tobytes()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(48000)
        wav_file.writeframes(pcm)
    return output.getvalue()


def main():
    for line in sys.stdin:
        try:
            request = json.loads(line)
            text = str(request.get("text", "")).strip()
            if not text or len(text) > 4000:
                raise ValueError("Некорректный запрос озвучки.")
            if provider == "piper":
                audio = synthesize_piper(text)
            elif provider == "silero":
                audio = synthesize_silero(text, str(request.get("speaker", "xenia")))
            else:
                raise ValueError("Неизвестный движок озвучки.")
            write_result({"ok": True, "wavBase64": base64.b64encode(audio).decode("ascii")})
        except Exception as error:
            write_result({"ok": False, "error": str(error)[:500]})


if __name__ == "__main__":
    main()
