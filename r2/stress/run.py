"""Run from repository root. Each scene gets a fresh process tree."""
from pathlib import Path
import os,sys,time,json,psutil,subprocess,signal,tempfile
root=Path('r2/stress')
out=root/'results'
cache=tempfile.mkdtemp(prefix='r2stress-')
cmd=['node_modules/.bin/tsx',str(root/'render.ts')]
def oom():
    return int(dict(line.split() for line in Path('/sys/fs/cgroup/memory.events').read_text().splitlines())['oom_kill'])
before=oom()
subprocess.run(cmd+['build',cache],check=True,timeout=180)
for number in range(1,31):
    paths=list((root/'scenes').glob(f'{number:02}-*.json'))
    if not paths:raise RuntimeError(f'Missing scene {number}')
    name=paths[0].stem
    folder=out/name
    if (folder/'measurement.json').exists():continue
    folder.mkdir(parents=True,exist_ok=True)
    start=time.monotonic()
    peak=0
    reason=''
    with (folder/'run.log').open('w') as log:
        proc=subprocess.Popen(cmd+[name,cache],stdout=log,stderr=log,start_new_session=True)
        parent=psutil.Process(proc.pid)
        try:
            while proc.poll() is None:
                rss=0
                try:
                    for p in [parent]+parent.children(recursive=True):
                        try:rss+=p.memory_info().rss
                        except psutil.NoSuchProcess:pass
                except psutil.NoSuchProcess:pass
                peak=max(peak,rss)
                if time.monotonic()-start>480 or rss>6*2**30:
                    reason='timeout or RSS cap'
                    break
                time.sleep(.2)
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid,signal.SIGKILL)
                proc.wait()
    def read(file):
        return json.loads((folder/file).read_text()) if (folder/file).exists() else {}
    stats=read('stages.json')
    qc=read('report.json')
    mp4=folder/'clip.mp4'
    row=dict(scene=name,seconds=json.loads(paths[0].read_text())['duration'],
             **{k:round(v,3) for k,v in stats.items()},wall_s=round(time.monotonic()-start,3),
             peak_mib=round(peak/2**20,1),bytes=mp4.stat().st_size if mp4.exists() else 0,
             frames=qc.get('metrics',{}).get('frames'),qc=qc.get('status','MISSING'),
             exit=proc.returncode,oom_delta=oom()-before,reason=reason)
    (folder/'measurement.json').write_text(json.dumps(row,indent=2)+'\n')
    print(json.dumps(row),flush=True)
    if row['oom_delta']:sys.exit('OOM')
