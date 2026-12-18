"""Additional evenly sampled video frames, independent of QC marks."""
import json,subprocess,sys
from pathlib import Path
for folder in sorted(Path('r2/stress/results').glob('*')):
    if not (folder/'measurement.json').exists() or (folder/'sample.jpg').exists():continue
    n=json.loads((folder/'measurement.json').read_text())['frames']
    frames=[int(n*t) for t in [.15,.36,.57,.76,.93]]
    select='+'.join(f'eq(n,{f})' for f in frames)
    subprocess.run(['ffmpeg','-v','error','-i',str(folder/'clip.mp4'),'-vf',
      f"select='{select}',scale=270:480,tile=5x1:padding=2:color=gray",'-frames:v','1','-q:v','2',str(folder/'sample.jpg')],check=True)
