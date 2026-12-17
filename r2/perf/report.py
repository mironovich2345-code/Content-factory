"""Publish compact measurements; preserve each QC verdict and each RSS/CPU sample."""
import argparse
from collections import defaultdict
import csv
import json
import math
import os
from pathlib import Path
from statistics import median
import tempfile

os.environ.setdefault('MPLCONFIGDIR', str(Path(tempfile.gettempdir())/'cf-perf-mpl'))
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

COLORS = ['#007F73','#C4552E','#5347A1']
LEVELS = ['simple','medium','high']
LABELS = ['Простая','Средняя','Высокая']


def read(path):
    return json.loads(path.read_text())


def write(path, obj):
    path.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n')


def table(path, rows):
    with path.open('w',newline='') as f:
        cols=list(dict.fromkeys(k for row in rows for k in row))
        writer=csv.DictWriter(f,fieldnames=cols,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def distribution(values):
    # No tail claim from a handful of observations. Descriptive only.
    n=len(values)
    return dict(n=n,minimum=min(values),maximum=max(values),
                p50=round(median(values),3) if n>=5 else None,
                p95=sorted(values)[math.ceil(.95*n)-1] if n>=30 else None)


def validate_rows(rows):
    seen=set()
    groups=defaultdict(list)
    # Aggregate-only samples lack process keys. A pair is identifiable by width.
    if not any('id' in r or 'iteration' in r for r in rows):
        for r in rows:
            if 'batch' not in r:
                continue
            key=(r['run'],r['batch'])
            groups[key].append(r)
        for key,jobs in groups.items():
            tag=jobs[0]['tag']
            if tag=='pair':
                if sorted(j['width'] for j in jobs)!=[720,1080]:
                    raise ValueError(f'Invalid pair: {key}')
            elif len(jobs)!=1 or tag in ('target','reuse'):
                raise ValueError(f'Missing process identities: {key}')
            if len({(j['batch_wall_s'],j['batch_with_qc_s']) for j in jobs})!=1:
                raise ValueError(f'Conflicting batch time: {key}')
        return
    for r in rows:
        if not {'run','id','iteration','batch','parallel','passes'} <= r.keys():
            raise ValueError('Incomplete job identity')
        key=(r['run'],r['id'],r['iteration'])
        if key in seen:
            raise ValueError(f'Duplicate result: {key}')
        seen.add(key)
        groups[(r['run'],r['batch'])].append(r)
    for key,jobs in groups.items():
        first=jobs[0]
        for field in ('tag','level','seconds','parallel','batch_wall_s','batch_with_qc_s','oom_kills'):
            if any(j[field]!=first[field] for j in jobs):
                raise ValueError(f'Inconsistent {field}: {key}')
        seconds=first['batch_with_qc_s']
        if not math.isfinite(seconds) or not 0 < first['batch_wall_s'] <= seconds:
            raise ValueError(f'Invalid batch time: {key}')
        lanes=defaultdict(list)
        for j in jobs:
            lanes[j['id']].append(j)
        if len(lanes)!=first['parallel']:
            raise ValueError(f'Incomplete parallel batch: {key}')
        for lane,passes in lanes.items():
            if any(p['passes']!=len(passes) or not 1<=p['iteration']<=len(passes) for p in passes):
                raise ValueError(f'Incomplete passes: {key} {lane}')


def validate_plan(rows, plan):
    expected={}
    for i,(tag,specs) in enumerate(plan):
        batch=f'{i:03}'
        for lane,spec in enumerate(specs):
            for iteration in range(1,spec['passes']+1):
                expected[(f'{batch}-{tag}-{lane}',iteration)]=(batch,tag,len(specs),spec)
    for row in rows:
        key=(row['id'],row['iteration'])
        if key not in expected:
            raise ValueError(f'Duplicate or unexpected job: {key}')
        batch,tag,count,spec=expected.pop(key)
        if ((row['batch'],row['tag'],row['parallel'])!=(batch,tag,count)
            or any(row[k]!=spec[k] for k in ('passes','level','seconds','width','mode','workers'))):
            raise ValueError(f'Job disagrees with plan: {key}')
    if expected:
        raise ValueError(f'Missing job: {next(iter(expected))}')


def stats(rows):
    validate_rows(rows)
    groups=defaultdict(list)
    for r in rows:
        if r['error'] or r['passes']!=1:continue
        tag={'smoke':'solo','workers':'solo'}.get(r['tag'],r['tag'])
        key=(tag,r['level'],r['seconds'],r['width'],r['workers'],r['parallel'])
        groups[key].append(r['process_wall_s'])
    fields=('load','level','seconds','width','workers','parallel')
    return [dict(zip(fields,k),**distribution(v)) for k,v in sorted(groups.items())]


def by_batch(rows):
    validate_rows(rows)
    groups=defaultdict(list)
    for r in rows:groups[(r['run'],r['batch'])].append(r)
    result=[]
    for (run,batch),jobs in groups.items():
        r=jobs[0]
        valid=sum(not j['error'] for j in jobs)
        result.append(dict(run=run,batch=batch,tag=r['tag'],level=r['level'],seconds=r['seconds'],
                           widths='/'.join(str(j['width']) for j in jobs),
                           jobs=len(jobs),passed=valid,oom_kills=r['oom_kills'],
                           render_wall_s=r['batch_wall_s'],with_qc_s=r['batch_with_qc_s'],
                           observed_jobs_per_min=round(60*valid/r['batch_with_qc_s'],4)))
    return result


def save_chart(fig,path):
    fig.tight_layout(pad=1.6)
    fig.savefig(path,dpi=145,bbox_inches='tight',facecolor='white')
    plt.close(fig)


def charts(out,rows,traces):
    plt.rcParams.update({'axes.spines.top':False,'axes.spines.right':False,'font.size':10,
                         'axes.titleweight':'bold','axes.grid':True,'grid.alpha':.18,'axes.axisbelow':True})
    matrix=[r for r in rows if r['tag'] in ('pair','solo') and not r['error']]
    if not matrix:return
    fig,axes=plt.subplots(2,2,figsize=(11,7),sharex=True,sharey=True)
    for i,tag in enumerate(('solo','pair')):
        for j,width in enumerate((720,1080)):
            ax=axes[i,j]
            for level,label,color in zip(LEVELS,LABELS,COLORS):
                points=defaultdict(list)
                for r in matrix:
                    if r['level']==level and r['tag']==tag and r['width']==width:
                        points[r['seconds']].append(r['process_wall_s'])
                xs=sorted(points)
                ax.plot(xs,[sum(points[x])/len(points[x]) for x in xs],color=color,label=label,
                        marker='o',linewidth=2)
            ax.set_title(('Один процесс' if i==0 else 'Два процесса')+f' · ширина {width} px')
            ax.set_xticks([10,20,35,45])
            ax.set_ylim(0,1.1*max(r['process_wall_s'] for r in matrix))
            if i==1:ax.set_xlabel('Длительность видео, с')
            if j==0:ax.set_ylabel('Время процесса, с')
    axes[0,0].legend(loc='upper left',frameon=False)
    save_chart(fig,out/'time.png')
    # No smoothing or resampling of measured per-process CPU / RSS traces.
    focus=[r for r in rows if r['level']=='high' and r['seconds']==35 and r['width']==1080
           and r['tag'] in ('solo','target') and not r['error']]
    if not focus:focus=matrix[:1]
    fig,axes=plt.subplots(2,1,figsize=(11,6),sharex=True)
    for r,color in zip(focus,COLORS):
        samples=traces[(r['run'],r['id'])]
        if not samples:continue
        t,rss,cpu=zip(*samples)
        label=r['id']+' · '+str(r['width'])+' px, '+str(r['seconds'])+' с'
        axes[0].plot(t,cpu,linewidth=1,color=color,label=label)
        axes[1].plot(t,rss,linewidth=1.4,color=color)
    axes[0].legend(loc='upper right',frameon=False,fontsize=8)
    axes[0].set_title('Нагрузка дерева каждого процесса · 100% соответствует одному ядру')
    axes[0].set_ylabel('CPU, %')
    axes[1].set_ylabel('Сумма RSS, МиБ')
    axes[1].set_xlabel('Секунды с запуска процесса')
    save_chart(fig,out/'resources.png')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('inputs',nargs='+',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    out=args.out
    out.mkdir(exist_ok=True,parents=True)
    rows,checks,env,traces=[],[],{},{}
    if len({p.resolve() for p in args.inputs})!=len(args.inputs):
        raise ValueError('Repeated input directory')
    inputs_seen=set()
    for j,folder in enumerate(args.inputs):
        name=f'run{j+1}'
        env[name]=read(folder/'environment.json')
        series=[dict(run=name,**json.loads(line)) for line in (folder/'runs.jsonl').read_text().splitlines()]
        validate_plan(series,read(folder/'plan.json'))
        validate_rows(series)
        identity=tuple(sorted((r['id'],r['iteration'],r['epoch'],r['sha256']) for r in series))
        if identity in inputs_seen:
            raise ValueError('Duplicate measurement series')
        inputs_seen.add(identity)
        for r in series:
            key=(name,r['id'])
            sub=folder/r['id']
            if key not in traces:traces[key]=read(sub/'trace.json')
            test=sub/(str(r['iteration']-1)+'.qc.json')
            qc=read(test) if test.exists() else {'status':'MISSING'}
            if qc['status']!=r['qc']:raise ValueError(f'QC mismatch: {key}')
            checks.append(dict(run=name,id=r['id'],iteration=r['iteration'],sha256=r['sha256'],**qc))
            rows.append(r)
    write(out/'environment.json',env)
    write(out/'results.json',rows)
    write(out/'qc.json',checks)
    table(out/'results.csv',rows)
    table(out/'batches.csv',by_batch(rows))
    table(out/'percentiles.csv',stats(rows))
    with (out/'samples.csv').open('w',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        writer.writerow(['run','id','elapsed_s','rss_mib','cpu_pct'])
        for key,values in traces.items():writer.writerows([*key,*v] for v in values)
    charts(out,rows,traces)
    print('Files:',len(rows),'QC PASS:',sum(r['qc']=='PASS' for r in rows))


if __name__=='__main__':
    main()
