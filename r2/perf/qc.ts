import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Config,status} from '../qc/config.js';
import {inspectMedia} from '../qc/media.js';
for(const dir of process.argv.slice(2)){
 const {width,fps,seconds,passes}=JSON.parse(readFileSync(join(dir,'spec.json'),'utf8'));
 const config=Config.parse({width,height:width*16/9,fps,duration:seconds});
 for(let i=0;i<passes;i++){
 const file=join(dir,i+'.mp4');
 const start=performance.now();
 const result=inspectMedia(file,config);
 writeFileSync(join(dir,i+'.qc.json'),JSON.stringify({...result,status:status(result.issues),qc_s:+((performance.now()-start)/1000).toFixed(3)}));
 }
}
