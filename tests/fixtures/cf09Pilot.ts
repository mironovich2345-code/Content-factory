import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Materials, ScenePackage } from '../../src/gptnative/types.js';

/**
 * Приёмочный сценарий CF-09.7, НЕ связанный с p34: «Как отличить фишинговое письмо» для вымышленной вселенной клиента.
 * Озвучка — реальная речь (espeak-ng), тайминги — по фактической длительности WAV. Сцены и план — ручные «ответы GPT» (не модель).
 */
const LINES = [
  'Пришло письмо: срочно подтвердите пароль.',
  'Сначала посмотрите на адрес отправителя.',
  'Если домен странный, это почти всегда обман.',
  'Не нажимайте ссылку, сообщите в службу безопасности.',
];

export const PILOT_LIBRARY = {
  schema: 'cf-universe/1', id: 'mailguard', version: 1,
  brief: 'вертикальных мультфильмов про кибербезопасность офиса для клиентов сервиса MailGuard',
  criticBrief: 'мультфильмов MailGuard про кибербезопасность',
  hero: 'guard',
  characters: [{ id: 'guard', label: 'Страж', kind: 'builtin', builtin: 'gennady', description: 'офисный эксперт по безопасности' }],
  props: [
    { id: 'warn', label: 'Знак тревоги', kind: 'svg', width: 220, height: 200, description: 'красный треугольник',
      svg: '<g><polygon points="110,10 210,190 10,190" fill="#d33" stroke="#222" stroke-width="8" stroke-linejoin="round"/><rect x="100" y="70" width="20" height="70" rx="6" fill="#fff"/><circle cx="110" cy="160" r="10" fill="#fff"/></g>' },
    { id: 'mail', label: 'Письмо', kind: 'builtin', builtin: 'message' },
  ],
  locations: [{ id: 'office', label: 'Офис', kind: 'builtin', builtin: 'cabinet' }],
  poses: [{ id: 'show', label: 'Показывает', kind: 'builtin', builtin: 'point' }],
  emotions: [{ id: 'alarm', label: 'Тревога', kind: 'builtin', builtin: 'confident' }],
};

export function buildPilotMaterials(dir: string): Materials {
  mkdirSync(path.join(dir, 'audio'), { recursive: true });
  let t = 0.3;
  const lines = LINES.map((text, i) => {
    const id = `l${i + 1}`;
    const wav = path.join(dir, 'audio', `${id}.wav`);
    execFileSync('espeak-ng', ['-v', 'ru', '-s', '150', '-w', `${wav}.raw.wav`, text]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${wav}.raw.wav`, '-ar', '48000', '-ac', '1', wav]);
    const durSec = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).toString().trim());
    const l = { id, text, actor: 'gennady', startSec: Math.round(t * 100) / 100, durSec: Math.round(durSec * 100) / 100, audio: `audio/${id}.wav` };
    t += durSec + 0.35;
    return l;
  });
  const totalSec = Math.round((t + 0.2) * 100) / 100;
  return { title: 'Как отличить фишинговое письмо (приёмка CF-09.7)', universe: 'mailguard', universeVersion: 1, library: PILOT_LIBRARY, fps: 30, look: 'chibi', totalSec, lines } as Materials;
}

const imp = "import React from 'react';\n";
const S1 = imp + `import { Stage, Location, Camera, Gennady, Prop, Asset, useScene, easeOutBack, PALETTE } from '@cf/kit';
export default function Scene() {
  const s = useScene();
  const k = easeOutBack(Math.min(1, s.t / 0.5));
  return (<Stage><Camera zoom0={1} zoom1={1.3} x1={640} y1={900}><Location id="cabinet" />
    <Prop type="message" x={700} y={1050} scale={1.4 * k} alert={s.t > 0.8} text="СРОЧНО" />
    <Asset id="warn" x={440} y={380} scale={1.1 * k} />
    <Gennady x={330} y={1350} scale={0.8} emotion="confident" pose="point" facing={1} /></Camera></Stage>);
}
`;
const S1_FIXED = imp + `import { Stage, Location, Gennady, Prop, Asset, useScene, easeOutBack } from '@cf/kit';
export default function Scene() {
  const s = useScene();
  const k = easeOutBack(Math.min(1, s.t / 0.4));
  return (<Stage><Location id="cabinet" />
    <Prop type="message" x={720} y={1000} scale={1.5 * k} alert text="СРОЧНО" />
    <Asset id="warn" x={470} y={300} scale={1.2 * k} />
    <Gennady x={300} y={1300} scale={0.8} emotion="confident" pose="point" facing={1} /></Stage>);
}
`;
const S2 = imp + `import { Stage, Location, Camera, Gennady, Prop, useScene, easeInOut, PALETTE } from '@cf/kit';
export default function Scene() {
  const s = useScene();
  const k = easeInOut((s.t - 0.4) / 0.6);
  return (<Stage><Camera zoom0={1.35} zoom1={1} x0={540} y0={900}><Location id="cabinet" />
    <Prop type="laptop" x={540} y={1050} scale={1.5} />
    <g transform={'translate(540 760) scale(' + k + ')'}><rect x={-380} y={-60} width={760} height={120} rx={26} fill={PALETTE.creamLight} stroke={PALETTE.ink} strokeWidth={7} />
      <text x={0} y={22} textAnchor="middle" fontSize={50} fontWeight={800} fill={PALETTE.red}>bank@secure-login.ru</text></g>
    <Gennady x={300} y={1400} scale={0.75} emotion="confident" pose="point" /></Camera></Stage>);
}
`;
const S3 = imp + `import { Stage, Location, Gennady, Asset, useScene, easeOutBack } from '@cf/kit';
export default function Scene() {
  const s = useScene();
  const k = easeOutBack(Math.min(1, (s.t - 0.3) / 0.5));
  return (<Stage><Location id="openOffice" />
    <Asset id="warn" x={430} y={420} scale={1.3 * k} />
    <Gennady x={540} y={1350} scale={0.7} emotion="confident" pose="explain" /></Stage>);
}
`;
const S4 = imp + `import { Stage, Location, Camera, Gennady, Prop, useScene } from '@cf/kit';
export default function Scene() {
  const s = useScene();
  return (<Stage><Camera zoom0={1} zoom1={1.4} x1={540} y1={1000}><Location id="cabinet" />
    <Prop type="phone" x={760} y={1150} scale={1.3} alert={s.t > 0.5} />
    <Gennady x={380} y={1450} scale={0.85} emotion="confident" pose="point" /></Camera></Stage>);
}
`;
export { S1_FIXED };

export function pilotPackage(m: Materials): ScenePackage {
  const L = m.lines;
  const bounds = [0, L[1]!.startSec, L[2]!.startSec, L[3]!.startSec, m.totalSec];
  const code = [S1, S2, S3, S4];
  const pos = ['top', 'top', 'bottom', 'top'] as const;
  return { scenes: code.map((component, i) => ({ id: `s${i + 1}`, startSec: bounds[i]!, durationSec: bounds[i + 1]! - bounds[i]!, text: L[i]!.text, subtitlePos: pos[i]!, component, assets: ['gennady', 'mailguard'], actions: [{ t: 0.3, what: 'герой показывает письмо' }] })) } as ScenePackage;
}

export function pilotPlan(m: Materials) {
  const shots = ['wide', 'medium', 'wide', 'close'] as const;
  const cams = ['push', 'pull', 'static', 'push'] as const;
  return { items: m.lines.map((l, i) => ({ lineId: l.id, action: 'герой показывает на предмет', objects: ['guard', 'mail'], example: 'письмо с тревожным знаком и поддельным адресом', composition: 'герой слева, предмет справа', startSec: l.startSec, endSec: l.startSec + l.durSec, shot: shots[i], camera: cams[i], interaction: 'показывает на письмо', focusY: 900, subtitlePos: i === 2 ? 'bottom' : 'top' })) };
}
