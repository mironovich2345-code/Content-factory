import {bundle} from '@remotion/bundler';
import {openBrowser,renderMedia,selectComposition} from '@remotion/renderer';
import {readFileSync,appendFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {preflight} from '../mg/preflight.js';

const dir=resolve(process.argv[2]!);
const spec=JSON.parse(readFileSync(join(dir,'spec.json'),'utf8'));
const {browser:browserExecutable,fps,seconds,level,workers,mode,width,workloads}=spec;
const inputProps={fps,seconds,layer:preflight(JSON.parse(readFileSync('r2/examples/'+workloads[level]+'.json','utf8')),fps)};
const stamp=(phase:string,pass:number,frames=0)=>appendFileSync(join(dir,'events.jsonl'),JSON.stringify({phase,pass,frames,ms:Date.now()})+'\n');
let url:string|undefined;
let browser:Awaited<ReturnType<typeof openBrowser>>|undefined;
try{
 for(let pass=0;pass<spec.passes;pass++){
 const began=performance.now();
 const build=!url||mode==='fresh';
 stamp('build',pass);
 if(build)url=await bundle({entryPoint:resolve('r2/perf/entry.tsx'),publicDir:null,outDir:join(dir,'bundle'+pass),webpackOverride:c=>({...c,resolve:{...c.resolve,extensionAlias:{'.js':['.tsx','.ts','.js']}}})});
 const built=performance.now();
 stamp('browser',pass);
 const launch=!browser;
 if(launch)browser=await openBrowser('chrome',{browserExecutable});
 const launched=performance.now();
 const opts={inputProps,serveUrl:url!,browserExecutable,puppeteerInstance:browser};
 const composition=await selectComposition({...opts,id:'Bench'});
 const selected=performance.now();
 stamp('render',pass);
 let last=0;
 await renderMedia({...opts,composition,codec:spec.codec,crf:spec.crf,pixelFormat:spec.pixelFormat,scale:width/1080,concurrency:workers,outputLocation:join(dir,pass+'.mp4'),onProgress:({renderedFrames})=>{if(renderedFrames-last>=30){stamp('progress',pass,renderedFrames);last=renderedFrames}}});
 const rendered=performance.now();
 if(mode!=='browser'||pass===spec.passes-1){
 await browser!.close({silent:true});browser=undefined;
 }
 const elapsed=(a:number,b:number)=>+( (b-a)/1000 ).toFixed(4);
 writeFileSync(join(dir,pass+'.json'),JSON.stringify({build_s:build?elapsed(began,built):0,browser_s:launch?elapsed(built,launched):0,select_s:elapsed(launched,selected),media_s:elapsed(selected,rendered),pass_s:elapsed(began,performance.now())}));
 stamp('done',pass);
 }
}finally{await browser?.close({silent:true})}
