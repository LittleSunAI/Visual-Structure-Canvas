"""Train a personal OpenWakeWord classifier on its frozen audio embeddings."""
import json
from pathlib import Path
import sys
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
import wave

root, job = map(Path, sys.argv[1:3])
sys.path.insert(0, str(root / "site"))
import numpy as np
from openwakeword.utils import AudioFeatures
import onnx
from onnx import helper, numpy_helper, TensorProto

config = json.loads((job / "job.json").read_text(encoding="utf-8-sig"))
rng = np.random.default_rng(1701)


def progress(stage, percent):
    print(json.dumps(dict(stage=stage, percent=percent)), flush=True)


def read(file, negative=False):
    with wave.open(str(file), "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
            raise ValueError("Samples must be mono PCM16 at 16 kHz")
        x = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)
    # Retain a short margin around speech before placing it in the model window.
    audible = np.flatnonzero(np.abs(x) > max(50, float(np.max(np.abs(x))) * .015))
    if len(audible) < 1600:
        raise ValueError("В одном из примеров недостаточно речи.")
    x = x[max(0, audible[0] - 1600):min(len(x), audible[-1] + 2400)]
    if negative:
        return x[:48000]
    if len(x) > 24000:
        raise ValueError("Обращение слишком длинное. Выберите короткое слово или фразу.")
    return x


features = AudioFeatures(inference_framework="onnx", ncpu=1)


def embed(audio, count, negative=False):
    rows = []
    for _ in range(count):
        scale = rng.uniform(.72, 1.45) if negative else rng.uniform(.88, 1.16)
        warped = np.interp(np.arange(0, len(audio), scale), np.arange(len(audio)), audio)
        offset = int(rng.integers(1600, 6400))
        clip = rng.normal(0, rng.uniform(0, 60), offset + len(warped) + 16000)
        clip[offset:offset + len(warped)] += warped * rng.uniform(.5, 1.2)
        features.reset()
        for _ in range(12):
            features(np.zeros(1280, dtype=np.int16))
        # Match the continuously sliding listener, including initial and trailing
        # windows. An offline centered window alone misses transient false wakes.
        for at in range(0, len(clip) - 1279, 1280):
            features(clip[at:at+1280].clip(-32768, 32767).astype(np.int16))
            end = at + 1280
            if negative or offset + len(warped) + 1280 <= end <= offset + len(warped) + 7680:
                rows.append(features.get_features(16).reshape(-1).copy())
    return np.asarray(rows, dtype=np.float32)


progress("features", 10)
positive = [embed(read(job / name), 16) for name in config["samples"]]
negative_groups = []
for index, name in enumerate(config["negatives"]):
    negative_groups.append(embed(read(job / name, negative=True), 2, negative=True))
    if index % 5 == 0:
        progress("features", 15 + int(40 * index / len(config["negatives"])))
noise_groups = []
for _ in range(20):
    noise = rng.normal(0, rng.uniform(2, 120), 32000).clip(-32768, 32767).astype(np.int16)
    noise_groups.append(features._get_embeddings(noise).reshape(1, -1))
# Keep entire negative utterances separate from training.
validation_neg = np.concatenate([embed(read(job / name, negative=True), 1, negative=True) for name in config["validationNegatives"]] + noise_groups[-10:])
training_neg = np.concatenate(negative_groups + noise_groups[:-10])


def fit(pos, neg, steps=600):
    x = np.concatenate((pos, neg))
    y = np.r_[np.ones(len(pos)), np.zeros(len(neg))].astype(np.float32)
    mean = x.mean(axis=0)
    std = np.maximum(x.std(axis=0), .05)
    x = (x - mean) / std
    init = np.random.default_rng(42)
    w1 = init.normal(0, .025, (x.shape[1], 32)).astype(np.float32)
    b1 = np.zeros(32, dtype=np.float32)
    w2 = init.normal(0, .05, (32, 1)).astype(np.float32)
    b2 = np.zeros(1, dtype=np.float32)
    parameters = [w1, b1, w2, b2]
    first = [np.zeros_like(value) for value in parameters]
    second = [np.zeros_like(value) for value in parameters]
    balance = np.where(y > 0, .5 / len(pos), .5 / len(neg)).astype(np.float32)
    for step in range(1, steps + 1):
        selection = init.integers(0, len(x), min(192, len(x)))
        batch, target, weight = x[selection], y[selection], balance[selection] * len(x) / len(selection)
        hidden = np.maximum(0, batch @ w1 + b1)
        logits = np.clip((hidden @ w2 + b2)[:, 0], -20, 20)
        error = ((1 / (1 + np.exp(-logits)) - target) * weight)[:, None]
        hidden_error = (error @ w2.T) * (hidden > 0)
        gradients = [batch.T @ hidden_error + .001*w1, hidden_error.sum(axis=0),
                     hidden.T @ error + .001*w2, error.sum(axis=0)]
        for at, (parameter, gradient) in enumerate(zip(parameters, gradients)):
            first[at] = .9 * first[at] + .1 * gradient
            second[at] = .999 * second[at] + .001 * gradient**2
            parameter -= .002 * (first[at] / (1 - .9**step)) / (np.sqrt(second[at] / (1 - .999**step)) + 1e-8)
    return mean, std, w1, b1, w2, b2


def scores(rows, fitted):
    mean, std, w1, b1, w2, b2 = fitted
    logits = (np.maximum(0, ((rows - mean) / std) @ w1 + b1) @ w2 + b2)[:, 0]
    return 1 / (1 + np.exp(-np.clip(logits, -20, 20)))


heldout = []
for index in range(5):
    fitted = fit(np.concatenate([rows for at, rows in enumerate(positive) if at != index]), training_neg)
    heldout.append(float(np.median(scores(positive[index], fitted))))
    progress("training", 60 + index * 5)
fitted = fit(np.concatenate(positive), training_neg)
negative_scores = scores(validation_neg, fitted)
threshold = max(.5, float(np.max(negative_scores)) + .05)
(job / "training-evaluation.json").write_text(json.dumps(dict(
    threshold=threshold, heldout=heldout, maximumNegative=float(np.max(negative_scores)),
    negativeWindows=len(negative_scores)
)), encoding="utf-8")
if threshold > .9 or min(heldout) < threshold:
    raise ValueError("Примеры пока не отделяются от обычной речи. Перезапишите обращение чётче или выберите более различимую фразу.")
progress("export", 90)
mean, std, w1, b1, w2, b2 = fitted
# Fold normalization into the linear layer so the listening model stays tiny.
w1 = w1 / std[:, None]
b1 = b1 - mean @ w1
graph = helper.make_graph([
    helper.make_node("Flatten", ["input"], ["flat"], axis=1),
    helper.make_node("Gemm", ["flat", "w1", "b1"], ["hidden"]),
    helper.make_node("Relu", ["hidden"], ["activation"]),
    helper.make_node("Gemm", ["activation", "w2", "b2"], ["logit"]),
    helper.make_node("Sigmoid", ["logit"], ["output"])
], "CanvasPersonalWake", [helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 16, 96])],
    [helper.make_tensor_value_info("output", TensorProto.FLOAT, [1, 1])],
    [numpy_helper.from_array(value.astype(np.float32), name) for name,value in (("w1",w1),("b1",b1),("w2",w2),("b2",b2))])
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
model.ir_version = 10
onnx.checker.check_model(model)
onnx.save(model, job / "model.onnx")
(job / "quality.json").write_text(json.dumps(dict(
    threshold=threshold, heldout=heldout, maximumNegative=float(np.max(negative_scores)),
    personalModel=True, recordedSamples=5, augmentedRecordings=80, positiveFeatureWindows=sum(len(rows) for rows in positive)
)), encoding="utf-8")
progress("complete", 100)
