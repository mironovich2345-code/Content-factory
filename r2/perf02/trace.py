"""Additional QC-only breakdown in the temporary after snapshot. Run after all media verification."""

import json
import subprocess as sp
import sys
import time
from pathlib import Path

root = Path(sys.argv[1])
folder = root / "after/r2/qc"
worker = (folder / "text-worker.ts").read_text()
# Leave the actual browser entry (and webpack cache key) untouched.
for token, stage in [
    ("const serveUrl =", "imports_input"),
    ("  const browserExecutable =", "bundle"),
    ("    const opts =", "open"),
    ("    let result:", "select"),
    ("    if (!result)", "still"),
    ("  rmSync(serveUrl", "close"),
]:
    assert worker.count(token) == 1
    worker = worker.replace(
        token, "console.error('TRACE " + stage + " '+performance.now());\n" + token
    )
path = folder / "trace.ts"
path.write_text(worker)
raw = sp.check_output(
    [
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        """
import {preflight} from './r2/mg/preflight.ts';
import {readFileSync} from 'node:fs';
process.stdout.write(JSON.stringify(preflight(JSON.parse(readFileSync('r2/examples/podcast.json','utf8')))));
""",
    ]
)
start = time.monotonic()
result = sp.run(
    ["node", "--import", "tsx", path], input=raw, capture_output=True, check=True
)
elapsed = time.monotonic() - start
assert json.loads(result.stdout) == []
prev = 0
times = {}
for line in result.stderr.decode().splitlines():
    if line.startswith("TRACE "):
        _, stage, ms = line.split()
        times[stage] = round(float(ms) / 1000 - prev, 4)
        prev = float(ms) / 1000
times["residual"] = round(elapsed - prev, 4)
times["total"] = round(elapsed, 4)
print(times)
(root / "trace.json").write_text(json.dumps(times, indent=2) + "\n")
