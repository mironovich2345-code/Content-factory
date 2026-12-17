import React from 'react';
import {Composition,getInputProps,registerRoot,useCurrentFrame} from 'remotion';
import {MotionLayer} from '../mg/Layer.js';
import {parseLayer} from '../mg/model.js';

const data=getInputProps();
const fps=Number(data.fps);
const layer=parseLayer(data.layer,fps);
const period=Math.round(fps*layer.duration);
function Bench(){
 const frame=useCurrentFrame();
 return <MotionLayer layer={layer} time={(frame%period)/fps}/>;
}
registerRoot(()=> <Composition id="Bench" component={Bench} width={1080} height={1920} fps={fps} durationInFrames={Number(data.seconds)*fps}/>);
