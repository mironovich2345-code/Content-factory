"""Run after the batch. No failed scene can disappear from the denominator."""
import csv,hashlib,json,math,statistics
from pathlib import Path
from collections import Counter
base=Path('r2/stress')
read=lambda p:json.loads(p.read_text())
rows=[]
for i,file in enumerate(sorted((base/'scenes').glob('*.json'))):
    scene=read(file)
    folder=base/'results'/file.stem
    row=read(folder/'measurement.json')
    report=read(folder/'report.json') if (folder/'report.json').exists() else {}
    metrics=report.get('metrics') or {}
    clip=folder/'clip.mp4'
    ok=(row['exit']==0 and row['bytes']>0 and row['frames']==scene['duration']*30
        and (metrics.get('width'),metrics.get('height'),metrics.get('fps'))==(1080,1920,30)
        and not any(x['code'] in ('DECODE','TRUNCATED','VIDEO_EMPTY') for x in report.get('issues',[])))
    items=scene['items']
    motion=scene['motion']
    children=sum(len(it.get('children',[])) for it in items)
    targets=sum(len(e['targets']) for e in motion['events'])
    row.update(group=['ads','education','UI','data','comparison','mixed'][i//5],
        items=len(items),children=children,events=len(motion['events']),targets=targets,
        cuts=max(0,len(motion['scenes'])-1),cursor=len(scene.get('cursor',{}).get('events',[])),
        rendered=bool(ok),issues=' '.join(x['code'] for x in report.get('issues',[])),
        sha256=hashlib.sha256(clip.read_bytes()).hexdigest() if clip.exists() else '')
    row['complexity']=row['items']+children+targets+row['cuts']+row['cursor']
    row['render_s_per_video_s']=round(row['render_s']/row['seconds'],3) if 'render_s' in row else None
    rows.append(row)
assert len(rows)==30
with open(base/'measurements.csv','w',newline='') as f:
    w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for r in rows for k in r)),lineterminator='\n')
    w.writeheader()
    w.writerows(rows)
def group(g):
    result={'n':len(g),'rendered':sum(x['rendered'] for x in g),'qc':dict(Counter(x['qc'] for x in g))}
    for k in ('prep_s','render_s','qc_s','wall_s','peak_mib','complexity','render_s_per_video_s'):
        vals=[r[k] for r in g if r.get(k) is not None]
        result[k]=dict(n=len(vals),min=min(vals,default=None),max=max(vals,default=None),
                       p50=statistics.median(vals) if len(vals)>=5 else None,
                       p95=sorted(vals)[math.ceil(.95*len(vals))-1] if len(vals)>=30 else None)
    return result
fixed=[r for r in rows if r['seconds']==15]
groups={rows[i]['group']:group(rows[i:i+5]) for i in range(0,30,5)}
groups['fixed']=group(fixed)
groups['all']=group(rows)
def ranks(data):
    ordered=sorted(data)
    return [ordered.index(x)+(ordered.count(x)-1)/2 for x in data]
def correlation(g):
    if any(r.get('render_s') is None for r in g):return None
    return statistics.correlation(ranks([r['complexity'] for r in g]),ranks([r['render_s'] for r in g]))
groups['spearman15']=correlation(fixed)
groups['spearman15_without_seats']=correlation([r for r in fixed if r['scene']!='26-seats'])
(base/'stats.json').write_text(json.dumps(groups,indent=2)+'\n')
print(groups['all'],groups['spearman15'])
