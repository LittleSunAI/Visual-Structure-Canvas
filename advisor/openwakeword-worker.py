import base64
import json
from pathlib import Path
import sys
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

sys.path.insert(0, str(Path(sys.argv[1]) / "site"))
import numpy as np
from openwakeword.model import Model

model = None
frame_size = 1280
generation = 0
utterance = None
samples = np.empty(0, dtype=np.int16)
detected = False
threshold = .5
phrase = "hey jarvis"


def emit(kind, **fields):
    print(json.dumps(dict(type=kind, generation=generation, **fields)), flush=True)


def reset_detector():
    model.reset()
    # The model ignores its first five frames. Prime with silence so the
    # first live syllable can contribute immediately.
    silence = np.zeros(frame_size, dtype=np.int16)
    for _ in range(12):
        model.predict(silence)


for line in sys.stdin:
    message = json.loads(line)
    kind = message["type"]
    if kind in ("init", "mode"):
        generation = message["generation"]
        if model is None:
            model = Model(wakeword_models=[message["modelPath"]] if message.get("modelPath") else ["hey_jarvis"], inference_framework="onnx", ncpu=1)
            threshold = message.get("threshold", .5)
            phrase = message.get("phrase", "hey jarvis")
        utterance = None
        samples = np.empty(0, dtype=np.int16)
        detected = False
        emit("ready" if kind == "init" else "mode-ready")
    elif message["generation"] != generation:
        continue
    elif kind == "utterance-start":
        reset_detector()
        utterance = message["utteranceId"]
        samples = np.empty(0, dtype=np.int16)
        detected = False
    elif kind == "utterance-end":
        utterance = None
    elif kind == "audio" and utterance is not None and message.get("utteranceId") == utterance:
        if detected:
            continue
        pcm = np.frombuffer(base64.b64decode(message["data"]), dtype="<i2")
        samples = np.concatenate((samples, pcm))
        while len(samples) >= frame_size:
            score = next(iter(model.predict(samples[:frame_size]).values()))
            samples = samples[frame_size:]
            if score >= threshold:
                detected = True
                emit("detected", utteranceId=utterance, phrase=phrase)
                break
