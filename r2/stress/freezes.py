"""Check visible changes in the progress strip during flagged freezes."""
import subprocess,json
from pathlib import Path
rows=[]
for file in sorted(Path('r2/stress/results').glob('*/report.json')):
    report=json.loads(file.read_text())
    for item in report['issues']:
        if item['code']!='FREEZE':continue
        start,end=item['start'],item['end']
        def crop(t):
            return subprocess.check_output(['ffmpeg','-v','error','-ss',str(t),'-i',report['video'],'-vf','crop=900:16:90:194','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
        a,b=crop(start+.05),crop(end-.08)
        assert len(a)==len(b)==900*16*3
        cols=sum(any(abs(a[i]-b[i])>35 for i in range(3*(900*8+x),3*(900*8+x)+3)) for x in range(900))
        rows.append(dict(scene=file.parent.name,start=start,end=end,changed_columns=cols))
Path('r2/stress/freezes.json').write_text(json.dumps(rows,indent=2)+'\n')
print(rows)
