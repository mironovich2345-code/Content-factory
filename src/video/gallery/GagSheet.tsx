import { Character } from '../characters/Character.js';
import type { LookId } from '../characters/specs.js';
import { GagLayer } from '../engine/Gags.js';
import { sampleActor } from '../engine/sample.js';
import { EPISODE_SCHEMA_VERSION, GAG_TYPES, parseEpisode } from '../engine/schema.js';
import { FONT_FAMILY, PALETTE as P, STYLE_ID } from '../style/tokens.js';

/** GENNADY 3.1: лист библиотеки гиперболизированных анимаций (кадр каждого гэга в характерный момент). */

export const GAG_LABEL_RU: Record<(typeof GAG_TYPES)[number], string> = {
  giantDrop: 'Огромный предмет',
  giantStack: 'Башня задач',
  giantClock: 'Гигантские часы',
  inflateHead: 'Голова надулась',
  shrink: 'Сжался',
  jawDrop: 'Челюсть упала',
  steam: 'Пар из ушей',
  sweatRain: 'Фонтан пота',
  shockLines: 'Шок',
  wingedMoney: 'Деньги улетают',
  brainGears: 'Мозг кипит',
  weight: 'Гиря дедлайна',
  brokenLadder: 'Карьерная лестница',
  bigBulb: 'Идея!',
};

const MOMENT: Record<string, number> = { giantDrop: 0.55, giantStack: 1.2, giantClock: 0.6, weight: 0.55, wingedMoney: 0.7, brokenLadder: 0.75 };
const TEXT: Record<string, string> = { weight: 'ДЕДЛАЙН', brokenLadder: 'КАРЬЕРА', giantStack: 'ЗАДАЧИ', giantDrop: 'ОТЧЁТ' };

export function gagDemoEpisode(look?: LookId) {
  return parseEpisode({
    schemaVersion: EPISODE_SCHEMA_VERSION,
    style: STYLE_ID,
    id: 'gag-sheet',
    title: 'Гэги GENNADY 3.1',
    cast: [{ id: 'gennady', character: 'gennady' }],
    ...(look ? { look } : {}),
    scenes: GAG_TYPES.map((type) => {
      const solo = ['giantDrop', 'giantStack', 'giantClock', 'brokenLadder'].includes(type);
      return {
        id: type.toLowerCase(),
        duration: 3,
        location: 'studio',
        camera: [{ t: 0, zoom: 1 }],
        actors: [{ ref: 'gennady', track: [{ t: 0, x: solo ? 300 : 540, y: 1780, scale: 0.62, emotion: type === 'bigBulb' ? 'pleased' : type === 'brainGears' ? 'thoughtful' : 'surprised', pose: 'stand' }] }],
        gags: [{ type, t: 0.2, d: 2.4, ...(solo ? { x: 760, y: type === 'giantClock' ? 1450 : 1760, scale: type === 'giantClock' ? 0.75 : 1 } : { actor: 'gennady' }), ...(TEXT[type] ? { text: TEXT[type] } : {}) }],
      };
    }),
  });
}

export function GagSheet({ t, look }: { t: number; look?: LookId }) {
  const ep = gagDemoEpisode(look);
  const cols = 3;
  const cw = 360;
  const ch = 344;
  return (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%">
      <rect width={1080} height={1920} fill={P.cream} />
      <text x={540} y={92} textAnchor="middle" fontSize={50} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
        Гиперболы GENNADY 3.1
      </text>
      <rect x={440} y={116} width={200} height={10} rx={5} fill={P.red} />
      {ep.scenes.map((scene, i) => {
        const type = GAG_TYPES[i]!;
        const tt = 0.2 + (MOMENT[type] ?? 0.9) + (t % 0.01);
        const actors = scene.actors.map((a) => sampleActor(ep, scene, a, tt));
        const x0 = (i % cols) * cw;
        const y0 = 150 + Math.floor(i / cols) * ch;
        const k = (ch - 56) / 1250;
        return (
          <g key={type}>
            <defs>
              <clipPath id={`gag${i}`}>
                <rect x={x0 + 10} y={y0 + 6} width={cw - 20} height={ch - 56} rx={14} />
              </clipPath>
            </defs>
            <rect x={x0 + 10} y={y0 + 6} width={cw - 20} height={ch - 56} rx={14} fill={P.creamLight} stroke={P.grey200} strokeWidth={3} />
            <g clipPath={`url(#gag${i})`}>
              <g transform={`translate(${x0 + cw / 2} ${y0 + 6}) scale(${k}) translate(-540 -640)`}>
                {actors.map((s) => (
                  <g key={s.ref} transform={`translate(${s.x} ${s.y}) scale(${s.scale * (1 + s.squash * 0.6)} ${s.scale * (1 - s.squash)})`}>
                    <Character spec={s.spec} face={s.face} pose={s.pose} hands={s.hands} motion={s.motion} uid={`g${i}`} />
                  </g>
                ))}
                <GagLayer scene={scene} actors={actors} t={tt} />
              </g>
            </g>
            <text x={x0 + cw / 2} y={y0 + ch - 18} textAnchor="middle" fontSize={28} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
              {GAG_LABEL_RU[type]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
