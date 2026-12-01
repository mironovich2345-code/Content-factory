import { Character, characterHeight, STILL } from '../characters/Character.js';
import { GENNADY_LOOKS, LOOK_VARIANTS, type LookId, specFor } from '../characters/specs.js';
import { type Emotion, EMOTION_LABEL_RU, EMOTION_PARAMS } from '../rig/emotions.js';
import { POSE_HANDS, POSE_PARAMS } from '../rig/poses.js';
import { FONT_FAMILY, PALETTE as P } from '../style/tokens.js';

/**
 * GENNADY 3.1: листы вариантов внешности для согласования владельцем.
 * Все рисуются тем же компонентом Character, что и ролики, — это реальный вид персонажа в мультфильме.
 */

const EMO: Emotion[] = ['surprised', 'outraged', 'pleased', 'sarcastic', 'scared', 'despair'];

function wrap(text: string, n: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of text.split(' ')) {
    if ((cur + ' ' + w).trim().length > n) {
      out.push(cur.trim());
      cur = w;
    } else cur += ` ${w}`;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Один вариант: персонаж в полный рост (жест эксперта) и шесть эмоций крупным планом. */
export function LookSheet({ look, t }: { look: LookId; t: number }) {
  const v = LOOK_VARIANTS[look];
  const spec = specFor('gennady', look);
  const h = characterHeight(spec);
  const full = 900 / h;
  return (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%">
      <rect width={1080} height={1920} fill={P.cream} />
      <text x={60} y={110} fontSize={40} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.red}>
        {look === 'classic' ? 'Сейчас' : `Вариант ${v.letter}`}
      </text>
      <text x={60} y={176} fontSize={v.title.length > 22 ? 44 : 58} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
        {v.title}
      </text>
      {wrap(v.idea, 44).map((l, i) => (
        <text key={i} x={60} y={232 + i * 40} fontSize={30} fontWeight={600} fontFamily={FONT_FAMILY} fill={P.grey900}>
          {l}
        </text>
      ))}
      <rect x={40} y={380} width={1000} height={980} rx={28} fill={P.creamLight} stroke={P.grey200} strokeWidth={4} />
      <g transform={`translate(300 1320) scale(${full * 0.92})`}>
        <Character spec={spec} face={EMOTION_PARAMS.confident} pose={POSE_PARAMS.explain} hands={POSE_HANDS.explain} motion={{ ...STILL, t, talk: 0.35, headTurn: 0.2 }} uid={`lk-${look}-full`} />
      </g>
      <g transform={`translate(770 1320) scale(${full * 0.74})`}>
        <Character spec={spec} face={EMOTION_PARAMS.surprised} pose={POSE_PARAMS.shrug} hands={POSE_HANDS.shrug} motion={{ ...STILL, t, headTurn: -0.3 }} uid={`lk-${look}-full2`} />
      </g>
      {EMO.map((e, i) => {
        const cx = 40 + (i % 3) * 340 + 160;
        const cy = 1390 + Math.floor(i / 3) * 260;
        const head = 860 * (spec.look ? (720 * spec.look.bodyY + 180 * spec.build.headScale) / 900 : 1);
        const k = 0.5 / spec.build.headScale;
        return (
          <g key={e}>
            <defs>
              <clipPath id={`lk-${look}-c${i}`}>
                <rect x={cx - 156} y={cy} width={312} height={200} rx={16} />
              </clipPath>
            </defs>
            <rect x={cx - 156} y={cy} width={312} height={200} rx={16} fill={P.creamLight} stroke={P.grey200} strokeWidth={3} />
            <g clipPath={`url(#lk-${look}-c${i})`}>
              <g transform={`translate(${cx} ${cy + 108}) scale(${k}) translate(0 ${head})`}>
                <Character spec={spec} face={EMOTION_PARAMS[e]} pose={POSE_PARAMS.stand} hands={POSE_HANDS.stand} motion={{ ...STILL, t }} uid={`lk-${look}-e${i}`} />
              </g>
            </g>
            <text x={cx} y={cy + 238} textAnchor="middle" fontSize={26} fontWeight={700} fontFamily={FONT_FAMILY} fill={P.ink}>
              {EMOTION_LABEL_RU[e]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Обзор: текущий образ и три варианта рядом, в одном масштабе. */
export function LooksOverview({ t }: { t: number }) {
  return (
    <svg viewBox="0 0 1080 1920" width="100%" height="100%">
      <rect width={1080} height={1920} fill={P.cream} />
      <text x={540} y={110} textAnchor="middle" fontSize={50} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
        Геннадий 3.1: варианты образа
      </text>
      <rect x={440} y={136} width={200} height={10} rx={5} fill={P.red} />
      {GENNADY_LOOKS.map((id, i) => {
        const v = LOOK_VARIANTS[id];
        const spec = specFor('gennady', id);
        const cx = (i % 2) * 540 + 270;
        const cy = 190 + Math.floor(i / 2) * 860;
        const k = 640 / characterHeight(spec);
        return (
          <g key={id}>
            <rect x={cx - 255} y={cy} width={510} height={830} rx={22} fill={P.creamLight} stroke={id === 'classic' ? P.grey300 : P.red} strokeWidth={id === 'classic' ? 4 : 6} />
            <g transform={`translate(${cx} ${cy + 720}) scale(${k})`}>
              <Character spec={spec} face={EMOTION_PARAMS[id === 'expressive' ? 'surprised' : id === 'caricature' ? 'sarcastic' : 'confident']} pose={POSE_PARAMS.explain} hands={POSE_HANDS.explain} motion={{ ...STILL, t, talk: 0.3 }} uid={`ov-${id}`} />
            </g>
            <text x={cx} y={cy + 780} textAnchor="middle" fontSize={32} fontWeight={800} fontFamily={FONT_FAMILY} fill={P.ink}>
              {v.short}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
