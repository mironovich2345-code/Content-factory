"""Check the balanced design, compare all repeated outputs and aggregate with equal weights."""

import csv
import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path
from statistics import mean

root = Path(sys.argv[1])
rows = list(csv.DictReader((root / "measurements.csv").open()))
groups = {"cafe": 10, "energy": 20, "podcast": 35}
versions = ["before", "after"]
assert Counter((r["name"], r["version"], int(r["iteration"])) for r in rows) == Counter(
    (n, v, i) for n in groups for v in versions for i in (1, 2)
)
summary = {}
for name, seconds in groups.items():
    subset = [r for r in rows if r["name"] == name]
    digests = []
    for r in subset:
        folder = root / f"{name}-{r['iteration']}-{r['version']}"
        clip = folder / "clip.mp4"
        assert hashlib.sha256(clip.read_bytes()).hexdigest() == r["sha256"]
        metrics = json.loads((folder / "media.json").read_text())["metrics"]
        assert [
            metrics[k]
            for k in ["width", "height", "fps", "duration", "frames", "codec"]
        ] == [1080, 1920, 30, seconds, seconds * 30, "h264"]
        assert (
            int(r["measured_frames"]) == seconds * 30
            and r["scene"] == r["media"] == "PASS"
        )
        # Decode independently after the timed series. Hash raw pixels in presentation order.
        digest = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-xerror",
                "-i",
                clip,
                "-an",
                "-pix_fmt",
                "yuv420p",
                "-f",
                "hash",
                "-hash",
                "sha256",
                "-",
            ],
            text=True,
        )
        digests.append(digest.strip().split("=")[1])
    item = {
        "mp4_identical": len({r["sha256"] for r in subset}) == 1,
        "decoded_sha256": digests,
    }
    for v in versions:
        bucket = [r for r in subset if r["version"] == v]
        item[v] = {
            k: round(mean(float(r[k]) for r in bucket), 5)
            for k in rows[0]
            if k.endswith("_s") or k == "peak_mib"
        }
    summary[name] = item
    print(name, item["mp4_identical"], len(set(digests)), flush=True)
(root / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
