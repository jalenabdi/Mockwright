"""Generate filler-word norms from natural conversational speech."""

import json
import re
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from statistics import quantiles
from typing import Any

from datasets.download.download_manager import DownloadManager

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.app.services.delivery import measure_turn  # noqa: E402

DATASET = "TheAgenticDataCompany/open-yap-1k"
REVISION = "cae5c0617b2e225422076599ef99516b73c637e3"
LICENSE = "CC-BY-4.0"
SHARDS = ("shard-00000.tar", "shard-00001.tar")
MIN_WORDS = 60
_SENTENCE = re.compile(r".+?(?:[.!?]+(?=\s|$)|$)", re.DOTALL)


def _dataset_urls() -> list[str]:
    base = f"https://huggingface.co/datasets/{DATASET}/resolve/{REVISION}"
    return [f"{base}/{shard}" for shard in SHARDS]


def _transcripts(archives: list[str]) -> list[str]:
    transcripts: list[str] = []
    for archive in archives:
        with tarfile.open(archive) as tar:
            for member in tar:
                if not member.isfile() or not member.name.endswith(".json"):
                    continue
                file = tar.extractfile(member)
                if file is None:
                    continue
                record: dict[str, Any] = json.load(file)
                transcripts.extend(
                    transcript["text"]
                    for transcript in record["transcripts"].values()
                )
    return transcripts


def _samples(transcript: str) -> list[str]:
    """Merge consecutive speaker utterances until every sample has 60+ words."""
    samples: list[str] = []
    pending: list[str] = []
    pending_words = 0
    for match in _SENTENCE.finditer(transcript):
        utterance = match.group().strip()
        if not utterance:
            continue
        pending.append(utterance)
        pending_words += measure_turn(None, utterance, None, 0)["words"]
        if pending_words >= MIN_WORDS:
            samples.append(" ".join(pending))
            pending = []
            pending_words = 0
    if pending:
        if samples:
            samples[-1] = f"{samples[-1]} {' '.join(pending)}"
        elif pending_words >= MIN_WORDS:
            samples.append(" ".join(pending))
    return samples


def _write_norms(sample_size: int, p75: float, p95: float) -> None:
    date = datetime.now(UTC).date().isoformat()
    destination = ROOT / "backend" / "app" / "services" / "filler_norms.py"
    destination.write_text(
        f'''"""Filler norms generated from {DATASET}.

Dataset revision: {REVISION}
Licence: {LICENSE}
Sample size: {sample_size} merged speaker utterances of at least {MIN_WORDS} words
Generated: {date}
"""

TYPICAL_MAX_PER_100_WORDS = {p75:.6f}
HIGH_MIN_PER_100_WORDS = {p95:.6f}
MIN_WORDS_FOR_LEVEL = {MIN_WORDS}
''',
        encoding="utf-8",
    )


def main() -> None:
    archives = DownloadManager().download(_dataset_urls())
    rates: list[float] = []
    for transcript in _transcripts(archives):
        for sample in _samples(transcript):
            turn = measure_turn(None, sample, None, 0)
            rates.append(sum(turn["fillers"].values()) * 100 / turn["words"])

    percentiles = quantiles(rates, n=100, method="inclusive")
    values = {
        "p50": percentiles[49],
        "p75": percentiles[74],
        "p90": percentiles[89],
        "p95": percentiles[94],
    }
    print(f"dataset: {DATASET}@{REVISION}")
    print(f"licence: {LICENSE}")
    print(f"samples: {len(rates)}")
    print(
        "fillers per 100 words: "
        + ", ".join(f"{name}={value:.6f}" for name, value in values.items())
    )
    _write_norms(len(rates), values["p75"], values["p95"])


if __name__ == "__main__":
    main()
