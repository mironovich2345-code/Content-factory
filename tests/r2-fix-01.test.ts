import {execFileSync} from 'node:child_process';
import {expect,it} from 'vitest';
import {parseLayer} from '../r2/mg/model.js';
import {inspectScene} from '../r2/qc/scene.js';
import {Config} from '../r2/qc/config.js';

const a={kind:'button',id:'a',x:100,y:100,w:200,h:100,enter:0};
const b={...a,id:'b',x:600};
const click={target:'a',t:0,dur:1,action:'click'};
const cursor={x:0,y:0,events:[click]};
const layer={duration:3,items:[a,b],cursor};
const codes=(scene:unknown,fps=30)=>inspectScene(scene,Config.parse({fps})).issues.map(i=>i.code);
const zoom={enter:2,entrance:'zoom',easing:'linear'};
it.each([
  {...a,...zoom},
  {...b,...zoom,kind:'browser',x:0,w:600,h:500,address:'x',tabs:['x'],children:[a]},
])('Z rejects contact during local or ancestor zoom %#',item=>{
  const scene={...layer,items:[item],cursor:{...cursor,events:[{...click,u:0}]}};
  expect(()=>parseLayer(scene)).toThrow(/zoom/i);
  expect(codes(scene)).toContain('SCENE_INVALID');
});
it.each([
  {...cursor,events:[{...click,dur:3}]},
  {...cursor,end:.5},
  {...cursor,end:1},
  {...cursor,events:[{...click,dur:2.99}]},
  {...cursor,events:[{...click,dur:.99},{...click,t:1}]},
])('C/D requires a visible click frame %#',c=>{
  const scene={...layer,cursor:c};
  expect(()=>parseLayer(scene)).toThrow();
  expect(codes(scene)).toContain('SCENE_INVALID');
});
it('C uses the host fps',()=>{
  const scene={...layer,cursor:{...cursor,events:[{...click,dur:2.96}]}};
  expect(codes(scene,24)).toContain('SCENE_INVALID');
  expect(codes(scene,30)).toEqual([]);
});
const raster=(src:string)=>({duration:3,items:[{...a,kind:'graphic',visual:{type:'image',alt:'x',src}}]});
const encode=(codec:string)=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=16x16','-frames:v','1','-c:v',codec,'-f','image2pipe','pipe:1']).toString('base64');
it.each(['A',encode('bmp')])('I/BMP rejects malformed or mislabeled raster %#',data=>{
  const scene=raster('data:image/png;base64,'+data);
  expect(()=>parseLayer(scene)).toThrow();
  expect(codes(scene)).toContain('ASSET');
});
it.each([['png','png'],['jpeg','mjpeg'],['webp','libwebp']] as const)('accepts real %s',(mime,codec)=>{
  expect(codes(raster('data:image/'+mime+';base64,'+encode(codec)))).toEqual([]);
});
const drag={t:1,dur:1,action:'drag',from:'a',target:'b'};
it('G sees the dropped card overlapping the destination',()=>{
  expect(codes({...layer,cursor:{...cursor,events:[click,drag]}})).toContain('OVERLAP');
});
it('A sees the dragged edge outside safe',()=>{
  expect(codes({...layer,items:[a,{...b,x:780}],motion:{},safe:{x:100,top:100,bottom:100},
    cursor:{...cursor,events:[click,{...drag,u:1}]}})).toContain('SAFE_MOTION');
});
