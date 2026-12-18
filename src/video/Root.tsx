import { Composition } from 'remotion';
import { Smoke } from './Smoke.js';

export const RemotionRoot: React.FC = () => (
  <Composition id="Smoke" component={Smoke} durationInFrames={30} fps={30} width={1080} height={1920} />
);
