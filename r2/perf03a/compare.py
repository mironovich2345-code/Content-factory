"""Compare the six post-FIX-03 reference measurements with a completed cached run."""

import csv
import hashlib
import json
import sys
from pathlib import Path

reference = Path("r2/perf02")
run = Path(sys.argv[1])


def index(folder):
    with (folder / "measurements.csv").open() as stream:
        rows = [r for r in csv.DictReader(stream) if r["version"] == "after"]
    keyed = {(r["name"], r["iteration"]): r for r in rows}
    assert len(rows) == len(keyed) == 6
    return keyed


def environment(folder):
    data = json.loads((folder / "env.json").read_text())
    del data["versions"]
    return data


assert environment(reference) == environment(run)
before, after = index(reference), index(run)
assert before.keys() == after.keys()
writer = csv.writer(sys.stdout, lineterminator="\n")
fields = [
    "prep_s",
    "build_s",
    "render_s",
    "text_worker_s",
    "qc_total_s",
    "wall_s",
    "peak_mib",
]
writer.writerow(
    [
        "scene",
        "iteration",
        *[f"{metric}_{v}" for metric in fields for v in ("02", "03a")],
        "qc_saved_s",
    ]
)
for (name, iteration), new in after.items():
    old = before[name, iteration]
    folder = run / f"{name}-{iteration}-after"
    assert json.loads((folder / "report.json").read_text())["textMeasured"]
    assert new["scene"] == new["media"] == "PASS"
    assert new["measured_frames"] == new["frames"] == old["frames"]
    assert (
        new["sha256"]
        == old["sha256"]
        == hashlib.sha256((folder / "clip.mp4").read_bytes()).hexdigest()
    )
    saved = float(old["qc_total_s"]) - float(new["qc_total_s"])
    writer.writerow(
        [
            name,
            iteration,
            *[row[k] for k in fields for row in (old, new)],
            round(saved, 4),
        ]
    )
