"""Measure the demo CLI and all descendants on Linux. Requires psutil."""
import json
import resource
import subprocess
import sys
import time
from pathlib import Path

import psutil


def measure(destination, universe):
    destination.mkdir(parents=True, exist_ok=True)
    start = time.monotonic()
    proc = subprocess.Popen([
        'node', '--import', 'tsx', 'r1/scripts/scene.ts', 'r3/focus.scene.json',
        str(destination), '--universe', universe,
    ])
    peak = 0
    while proc.poll() is None:
        try:
            root = psutil.Process(proc.pid)
            group = [root, *root.children(recursive=True)]
        except psutil.Error:
            continue
        usage = 0
        for child in group:
            try:
                usage += child.memory_info().rss
            except psutil.Error:
                pass  # An encoder or Chromium subprocess may have exited.
        peak = max(peak, usage)
        time.sleep(.25)
    total = time.monotonic() - start
    cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
    seconds = cpu.ru_utime + cpu.ru_stime
    data = dict(wallSec=round(total, 3), cpuSec=round(seconds, 3),
                cpuPercent=round(seconds * 100 / total, 1),
                peakRSSMiB=round(peak / 1048576), exit=proc.returncode)
    print(data)
    (destination / 'bench.json').write_text(json.dumps(data, indent=2))
    return proc.returncode


if __name__ == '__main__':
    sys.exit(measure(Path(sys.argv[1]), sys.argv[2]))
