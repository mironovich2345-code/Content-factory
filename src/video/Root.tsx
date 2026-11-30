import { Composition } from 'remotion';
// webpack (Remotion) импортирует JSON штатно; атрибут import не нужен в бандле
// @ts-expect-error TS1543: NodeNext требует `with { type: 'json' }`, а бандлер Remotion его не требует
import episodeJson from './episodes/ai-replacement.json';
import { EpisodeVideo, type EpisodeProps } from './engine/EpisodeVideo.js';
import { episodeDurationSec, parseEpisode } from './engine/schema.js';
import { resolveCta } from './engine/cta.js';
import { Sheet, type SheetProps } from './gallery/Sheets.js';
import { Smoke } from './Smoke.js';
import { FRAME } from './style/tokens.js';

const demo = parseEpisode(episodeJson);

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Smoke" component={Smoke} durationInFrames={30} fps={30} width={1080} height={1920} />
    <Composition
      id="Episode"
      component={EpisodeVideo}
      fps={FRAME.fps}
      width={FRAME.width}
      height={FRAME.height}
      durationInFrames={Math.round(episodeDurationSec(demo) * FRAME.fps)}
      defaultProps={{ episode: demo, platform: 'youtube' } satisfies EpisodeProps}
      calculateMetadata={({ props }) => {
        const ep = parseEpisode(props.episode);
        const withCta = resolveCta(ep, props.platform).show;
        return { durationInFrames: Math.round(episodeDurationSec(ep, withCta) * FRAME.fps), props: { ...props, episode: ep } };
      }}
    />
    <Composition id="Sheet" component={Sheet} fps={30} width={1080} height={1920} durationInFrames={150} defaultProps={{ mode: 'cast' } satisfies SheetProps} />
  </>
);
