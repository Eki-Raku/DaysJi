"""Offline comparison for the three INT8 Zipformer candidates. No audio or transcripts logged."""
import argparse
import collections
import io
import json
from pathlib import Path
import re
import statistics
import time
import unicodedata

import pyarrow.parquet as parquet
import sherpa_onnx
import soundfile

# Directories contain one INT8 encoder, decoder, joiner, and their tokens.txt.
def units(text):
    text = unicodedata.normalize("NFKC", text).lower().replace("’", "'")
    return re.findall(r"[\u3400-\u9fff]|[a-z]+(?:'[a-z]+)*|[0-9]", text)


def distance(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        nxt = [i]
        for j, y in enumerate(b, 1):
            nxt.append(min(row[j] + 1, nxt[-1] + 1, row[j - 1] + (x != y)))
        row = nxt
    return row[-1]


def evaluate(folder, dataset):
    files = {"tokens": folder / "tokens.txt"}
    for key in ("encoder", "decoder", "joiner"):
        files[key], = folder.glob(key + "*.int8.onnx")
    t0 = time.perf_counter()
    engine = sherpa_onnx.OnlineRecognizer.from_transducer(
        **{k: str(f) for k, f in files.items()}, num_threads=2, enable_endpoint_detection=False,
        decoding_method="greedy_search", sample_rate=16000
    )
    report = dict(model=folder.name, bytes=sum(f.stat().st_size for f in files.values()),
                  load_ms=round(1000*(time.perf_counter()-t0)), runtime=sherpa_onnx.__version__)
    counts = collections.defaultdict(collections.Counter)
    first = []
    for batch in parquet.ParquetFile(dataset).iter_batches(batch_size=32):
        for row in batch.to_pylist():
            samples, rate = soundfile.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32")
            assert rate == 16000 and samples.ndim == 1
            ref = units(row['transcription'])
            t0 = time.perf_counter()
            stream = engine.create_stream()
            seen = False
            for i in range(0, len(samples), 1600):
                stream.accept_waveform(rate, samples[i:i+1600])
                while engine.is_ready(stream):
                    engine.decode_stream(stream)
                if not seen and engine.get_result(stream).strip():
                    seen = True
                    first.append(min(i+1600, len(samples)) / rate)
            stream.accept_waveform(rate, [0.] * 8000)
            stream.input_finished()
            while engine.is_ready(stream):
                engine.decode_stream(stream)
            hyp = units(engine.get_result(stream))
            elapsed = time.perf_counter() - t0
            for group in [row["language"]] + (["zh+mixed"] if row["language"] in ("zh","mixed") else []):
                counts[group].update(n=1, units=len(ref), edits=distance(ref,hyp),
                                     seconds=len(samples)/rate, decode=elapsed, partial=int(seen))
    for group, c in counts.items():
        report[group] = dict(n=c['n'], edits=c['edits'], units=c['units'],
                             error_pct=round(c['edits']*100/c['units'],2),
                             rtf=round(c['decode']/c['seconds'],4), partial=c['partial'])
    report['first_nonempty_audio_sec_median'] = statistics.median(first) if first else None
    print(json.dumps(report),flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path)
    parser.add_argument("models", nargs="+", type=Path)
    args = parser.parse_args()
    for model in args.models:
        evaluate(model, args.dataset)
