"""Local-only benchmark. Run from the repository root. One active batch at a time."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import time
import psutil

ROOT = Path('r2/perf')
CG = Path('/sys/fs/cgroup')
TSX = 'node_modules/.bin/tsx'
clock = time.monotonic


def read(path):
    return json.loads(path.read_text())


def save(path, obj):
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False)+'\n')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def host(cmd):
    return subprocess.check_output(cmd, text=True).splitlines()[0]


def counter(file, key):
    path = CG/file
    return int(dict(line.split() for line in path.read_text().splitlines())[key]) if path.exists() else None


def environment(config):
    sources = [Path('r2/examples')/(n+'.json') for n in config['workloads'].values()]
    return dict(utc=time.strftime('%FT%TZ',time.gmtime()),os=platform.platform(),
        base=host(['git','rev-parse','HEAD']),platform=platform.machine(),
        cpu=next(s.split(':',1)[1].strip() for s in Path('/proc/cpuinfo').read_text().splitlines() if 'model name' in s),
        logical=psutil.cpu_count(),affinity=sorted(os.sched_getaffinity(0)),ramBytes=psutil.virtual_memory().total,
        limits={n:(CG/n).read_text().strip() for n in ['cpu.max','memory.max','pids.max'] if (CG/n).exists()},
        node=host(['node','--version']),chromium=host([config['browser'],'--version']),
        ffmpeg=host(['ffmpeg','-version']),ffprobe=host(['ffprobe','-version']),
        python=platform.python_version(),psutil=psutil.__version__,
        packages={n:read(Path('node_modules')/n/'package.json')['version'] for n in ['remotion','@remotion/renderer','@remotion/bundler','tsx']},
        sha256={str(p):sha(p) for p in sources+[Path('package-lock.json'),ROOT/'matrix.json',ROOT/'entry.tsx',ROOT/'render.ts',ROOT/'qc.ts',ROOT/'run.py']})


def plan(c):
    def spec(level, sec, width, workers=None, mode='fresh', passes=1):
        return dict(c,level=level,seconds=sec,width=width,workers=workers or c['workers'],mode=mode,passes=passes)
    yield 'smoke',[spec('medium',10,720)]
    for sec in c['seconds']:
        for level in c['workloads']:
            for width in c['widths']:
                yield 'solo',[spec(level,sec,width)]
    for sec in c['seconds']:
        for level in c['workloads']:
            yield 'pair',[spec(level,sec,w) for w in c['widths']]
    a=c['ablation']
    for workers in a['workers']+[c['workers']]:
        yield 'workers',[spec(a['level'],a['seconds'],a['width'],workers)]
    for mode in ['fresh','bundle','browser']:
        yield 'reuse',[spec(a['level'],a['seconds'],a['width'],mode=mode,passes=2)]
    yield 'target',[spec('high',35,1080),spec('high',35,1080)]


def kill(proc):
    try:
        os.killpg(proc.pid,signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid,signal.SIGKILL)
            proc.wait()
    except ProcessLookupError:
        pass


def sample(job,now):
    rss=cpu=0
    try:
        root=psutil.Process(job['proc'].pid)
        for p in [root]+root.children(recursive=True):
            try:
                with p.oneshot():
                    rss+=p.memory_info().rss
                    times=p.cpu_times()
                    used=times.user+times.system
                    cpu+=max(0,used-job['pids'].get(p.pid,0))
                    job['pids'][p.pid]=used
            except psutil.Error:
                pass
    except psutil.Error:
        pass
    elapsed=now-job['start']
    job['trace'].append([round(elapsed,3),round(rss/1048576,2),round(cpu*100/max(.001,now-job['last']),2)])
    job['last']=now
    event=job['dir']/'events.jsonl'
    if event.exists() and event.stat().st_size!=job['size']:
        job.update(size=event.stat().st_size,beat=now)
    cfg=job['cfg']
    if elapsed>cfg['timeoutSeconds']*cfg['passes'] or now-job['beat']>cfg['stallSeconds']:
        job['error']='stall' if now-job['beat']>cfg['stallSeconds'] else 'timeout'
        kill(job['proc'])


def batch(folder,tag,batch_id,specs,submitted):
    jobs=[]
    oom=counter('memory.events','oom_kill')
    started=clock()
    wall_start=time.time()
    try:
        for lane,cfg in enumerate(specs):
            key=f'{batch_id}-{tag}-{lane}'
            path=folder/key
            path.mkdir()
            save(path/'spec.json',cfg)
            start=clock()
            with (path/'log.txt').open('w') as log:
                p=subprocess.Popen([TSX,'r2/perf/render.ts',str(path)],stdout=log,stderr=log,start_new_session=True)
            jobs.append(dict(key=key,dir=path,cfg=cfg,proc=p,pids={},start=start,beat=start,last=start,trace=[],size=0,error=''))
        while any('end' not in j for j in jobs):
            for j in jobs:
                if 'end' in j:continue
                if j['proc'].poll() is None:sample(j,clock())
                else:j['end']=clock()
            time.sleep(.02 if all('end' in j for j in jobs) else specs[0]['sampleSeconds'])
    finally:
        for j in jobs:
            if j['proc'].poll() is None:kill(j['proc'])
    elapsed=max(j['end'] for j in jobs)-started
    new_oom=counter('memory.events','oom_kill')
    dirs=[str(j['dir']) for j in jobs if any(j['dir'].glob('*.mp4'))]
    if dirs:
        subprocess.run([TSX,'r2/perf/qc.ts',*dirs],check=False)
    total=clock()-started
    rows=[]
    for j in jobs:
        cfg,path=j['cfg'],j['dir']
        trace=j['trace']
        times=[0]+[t[0] for t in trace]
        def mean(col):
            return round(sum((times[i+1]-times[i])*s[col] for i,s in enumerate(trace))/max(.001,times[-1]),2)
        save(path/'trace.json',trace)
        wall=j['end']-j['start']
        for i in range(cfg['passes']):
            stem=path/str(i)
            mp4=stem.with_suffix('.mp4')
            measured=read(stem.with_suffix('.json')) if stem.with_suffix('.json').exists() else {}
            qc=read(stem.with_suffix('.qc.json')) if stem.with_suffix('.qc.json').exists() else {}
            error=j['error'] or ('render' if j['proc'].returncode or not measured else 'qc' if qc.get('status')!='PASS' else '')
            row=dict(id=j['key'],batch=batch_id,tag=tag,level=cfg['level'],seconds=cfg['seconds'],width=cfg['width'],
                workers=cfg['workers'],parallel=len(jobs),mode=cfg['mode'],iteration=i+1,passes=cfg['passes'],
                epoch=round(wall_start+j['start']-started,3),queue_s=round(j['start']-submitted,3),
                process_wall_s=round(wall,3),batch_wall_s=round(elapsed,3),batch_with_qc_s=round(total,3),
                rss_mean_mib=mean(1),rss_peak_mib=max([s[1] for s in trace],default=0),cpu_mean_pct=mean(2),
                cpu_peak_pct=max([s[2] for s in trace],default=0),oom_kills=None if oom is None else new_oom-oom,
                bytes=mp4.stat().st_size if mp4.exists() else 0,sha256=sha(mp4) if mp4.exists() else '',
                qc=qc.get('status','MISSING'),qc_s=qc.get('qc_s'),exit=j['proc'].returncode,error=error,**measured)
            row['fps']=round(cfg['seconds']*cfg['fps']/measured['media_s'],3) if measured else None
            rows.append(row)
    return rows


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--out',required=True,type=Path)
    parser.add_argument('--groups',default='smoke')
    parser.add_argument('--repeat',type=int,default=1)
    parser.add_argument('--seconds',type=int,choices=[10,20,35,45])
    parser.add_argument('--level',choices=['simple','medium','high'])
    args=parser.parse_args()
    c=read(ROOT/'matrix.json')
    groups=args.groups.split(',')
    batches=[(tag,specs) for tag,specs in plan(c) if (tag in groups or ('all' in groups and tag!='smoke'))
        and (not args.seconds or specs[0]['seconds']==args.seconds) and (not args.level or specs[0]['level']==args.level)]
    if not batches or args.repeat<1:parser.error('empty selection')
    folder=args.out
    folder.mkdir(parents=True)
    save(folder/'environment.json',environment(c))
    save(folder/'plan.json',batches*args.repeat)
    submitted=clock()
    for i,(tag,specs) in enumerate(batches*args.repeat):
        if (folder/'STOP').exists():raise SystemExit('Queue stopped')
        rows=batch(folder,tag,f'{i:03}',specs,submitted)
        with (folder/'runs.jsonl').open('a') as f:
            for row in rows:
                f.write(json.dumps(row)+'\n')
                print(row['id'],row['level'],row['width'],row['seconds'],row['process_wall_s'],row['qc'],row['error'],flush=True)
        if any(r['error'] or r['oom_kills'] for r in rows):raise SystemExit('Stopped after anomaly')


if __name__=='__main__':
    signal.signal(signal.SIGTERM,lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    main()
