"""Run from repo root. Only extracts snapshots and writes to a new temporary directory."""

import csv
import hashlib
import json
import os
import pathlib
import shutil
import subprocess as sp
import sys
import tempfile
import time

import psutil

P = pathlib.Path
root = P(tempfile.mkdtemp(prefix="perf02-"))
print(root, flush=True)
versions = {
    "before": "0b80d31d2f0ebd72be10944723c8de4833015355",
    "after": "8dbe3d9013071e6e80765c633a918481feb3b8c6",
}
cached = sys.argv[1:] == ["--perf03a"]
if cached:
    versions = {"after": "625d0ff9d8d1dba8f21e0b52250f5d660d8d94d7"}
    cache = P("node_modules/.cache/r2-text")

    def generations():
        return {p.name for p in cache.glob("build-*")}

    initial = generations()
cases = {"cafe": 10, "energy": 20, "podcast": 35}


def sha(f):
    return hashlib.sha256(f.read_bytes()).hexdigest()


for v, ref in versions.items():
    src = root / v
    src.mkdir()
    archive = sp.check_output(
        ["git", "archive", ref, "r2/mg", "r2/qc", "package.json", "tsconfig.json"]
    )
    sp.run(["tar", "-x", "-C", src], input=archive, check=True)
    if cached:
        shutil.copyfile("package-lock.json", src / "package-lock.json")
    (src / "node_modules").symlink_to(P("node_modules").resolve())
    # Make an instrumented entry only in the temporary snapshot. Keep both original hooks intact.
    p = src / "r2/mg/index.tsx"
    s = p.read_text()
    for old, new in [
        ("time={frame / fps}", "time={(frame % Math.round(layer.duration*fps)) / fps}"),
        (
            "React.useLayoutEffect(() => {",
            "React.useLayoutEffect(() => { const t=performance.now(); try {",
        ),
        (
            "  }, [frame]);",
            """  } finally {console.log('PERF02 '+frame+' '+(performance.now()-t));}
  }, [frame]);""",
        ),
    ]:
        assert s.count(old) == 1
        s = s.replace(old, new)
    p.with_name("bench.tsx").write_text(s)


def fonts():
    paths = sorted(
        set(sp.check_output(["fc-list", "--format=%{file}\\n"], text=True).splitlines())
    )
    assert paths
    return hashlib.sha256("".join(sha(P(f)) for f in paths).encode()).hexdigest()


sources = [P("r2/examples/" + k + ".json") for k in cases] + [P("package-lock.json")]


def fingerprints():
    return {str(f): sha(f) for f in sources}


env = {
    "versions": versions,
    "inputs": fingerprints(),
    "fonts": fonts(),
    "cpu": P("/sys/fs/cgroup/cpu.max").read_text().strip(),
    "memory": P("/sys/fs/cgroup/memory.max").read_text().strip(),
}
for cmd in ["node -v", "chromium --version", "ffmpeg -version"]:
    env[cmd] = sp.check_output(cmd.split(), text=True).splitlines()[0]
(root / "env.json").write_text(json.dumps(env, indent=2) + "\n")


def run(v, name, iteration):
    seconds = cases[name] if iteration else 0
    d = root / f"{name}-{iteration}-{v}"
    d.mkdir()
    assert fingerprints() == env["inputs"] and fonts() == env["fonts"]
    peak = 0
    print("start", d.name, flush=True)
    with (d / "log").open("w") as out:
        start = time.monotonic()
        p = sp.Popen(
            [
                "node",
                "--import",
                "tsx",
                "r2/perf02/pass.mjs",
                root / v,
                d,
                name,
                str(seconds),
            ],
            stdout=out,
            stderr=sp.STDOUT,
            start_new_session=True,
        )
        proc = psutil.Process(p.pid)
        while p.poll() is None:
            try:
                rss = 0
                for c in [proc] + proc.children(recursive=True):
                    try:
                        rss += c.memory_info().rss
                    except psutil.NoSuchProcess:
                        pass
                peak = max(peak, rss)
            except psutil.NoSuchProcess:
                pass
            if time.monotonic() - start > 600 or peak > 6 * 2**30:
                os.killpg(p.pid, 9)
                raise RuntimeError("limit")
            try:
                p.wait(timeout=0.2)
            except sp.TimeoutExpired:
                pass
        wall = time.monotonic() - start
    if p.returncode:
        raise RuntimeError((d / "log").read_text()[-1800:])
    shutil.rmtree(d / "bundle")
    if cached:
        current = generations() - initial
        marker = root / "warm.json"
        if not iteration:
            assert len(current) == 1
            warm = json.loads((d / "times.json").read_text())
            warm["generation"] = current.pop()
            marker.write_text(json.dumps(warm, indent=2) + "\n")
        else:
            assert current == {json.loads(marker.read_text())["generation"]}
    if not iteration:
        return
    data = json.loads((d / "times.json").read_text())
    row = dict(
        name=name,
        seconds=seconds,
        iteration=iteration,
        version=v,
        **data,
        wall_s=wall,
        peak_mib=peak / 2**20,
        bytes=(d / "clip.mp4").stat().st_size,
        sha256=sha(d / "clip.mp4"),
    )
    row["startup_s"] = wall - sum(
        row[k] for k in ["prep_s", "build_s", "render_s", "close_s", "qc_total_s"]
    )
    row = {
        k: round(val, 4) if isinstance(val, float) else val for k, val in row.items()
    }
    print(row, flush=True)
    with (root / "measurements.csv").open("a") as f:
        writer = csv.DictWriter(f, fieldnames=row.keys(), lineterminator="\n")
        if f.tell() == 0:
            writer.writeheader()
        writer.writerow(row)


for v in versions:
    run(v, "cafe", 0)
for i in (1, 2):
    for name in cases:
        for v in list(versions) if i == 1 else list(reversed(versions)):
            run(v, name, i)
