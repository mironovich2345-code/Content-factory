import type React from 'react';
import { PALETTE as P, STROKE } from '../style/tokens.js';

/**
 * Локации. Рисуются в координатах кадра 1080×1920 с запасом по краям (−200…1280)
 * для движения камеры. Пол — y = 1600 (на этой линии стоят персонажи).
 * Фон приглушён (кремовый/светло-серый), чтобы персонажи и реквизит оставались главными.
 */

export const LOCATIONS = ['cabinet', 'openOffice', 'meetingRoom', 'salesDept', 'bossOffice', 'abstract', 'bedroom', 'homeOffice', 'studio', 'studioDark'] as const;
export type LocationId = (typeof LOCATIONS)[number];

export const LOCATION_LABEL_RU: Record<LocationId, string> = {
  cabinet: 'рабочий кабинет',
  openOffice: 'открытый офис',
  meetingRoom: 'переговорная',
  salesDept: 'отдел продаж',
  bossOffice: 'кабинет руководителя',
  abstract: 'абстрактный фон для объяснений',
  bedroom: 'спальня',
  homeOffice: 'рабочее место дома',
  studio: 'студия (светлый фон для объяснений)',
  studioDark: 'студия (тёмный фон для акцентов)',
};

export const FLOOR_Y = 1600;
const L = -200;
const R = 1280;
const W = R - L;
const soft = { stroke: P.grey400, strokeWidth: STROKE.thin, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

function Room({ wall = P.cream, floor = P.creamDark, children }: { wall?: string; floor?: string; children?: React.ReactNode }) {
  return (
    <g>
      <rect x={L} y={-200} width={W} height={FLOOR_Y + 200} fill={wall} />
      <rect x={L} y={FLOOR_Y} width={W} height={2400 - FLOOR_Y} fill={floor} />
      <line x1={L} y1={FLOOR_Y} x2={R} y2={FLOOR_Y} stroke={P.grey400} strokeWidth={6} />
      {children}
    </g>
  );
}

function Window({ x, y, w, h, blinds = false }: { x: number; y: number; w: number; h: number; blinds?: boolean }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill={P.creamLight} stroke={P.grey400} strokeWidth={8} />
      <line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y + h} stroke={P.grey400} strokeWidth={6} />
      {blinds && Array.from({ length: Math.floor(h / 36) }, (_, i) => <line key={i} x1={x} y1={y + 20 + i * 36} x2={x + w} y2={y + 20 + i * 36} stroke={P.grey200} strokeWidth={6} />)}
    </g>
  );
}

function Shelf({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <rect x={x} y={y} width={260} height={16} fill={P.grey300} />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <rect key={i} x={x + 14 + i * 38} y={y - 70 - (i % 3) * 10} width={28} height={70 + (i % 3) * 10} fill={i === 2 ? P.redSoft : i % 2 ? P.grey300 : P.grey200} />
      ))}
    </g>
  );
}

function Plant({ x }: { x: number }) {
  return (
    <g>
      {[-30, 0, 30].map((a, i) => (
        <ellipse key={i} cx={x} cy={FLOOR_Y - 230} rx={34} ry={110} fill={P.grey300} transform={`rotate(${a} ${x} ${FLOOR_Y - 140})`} />
      ))}
      <path d={`M ${x - 60} ${FLOOR_Y - 150} L ${x + 60} ${FLOOR_Y - 150} L ${x + 46} ${FLOOR_Y} L ${x - 46} ${FLOOR_Y} Z`} fill={P.grey200} />
    </g>
  );
}

function BackgroundDesk({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} opacity={0.9}>
      <rect x={-110} y={-120} width={110} height={74} rx={6} fill={P.grey300} />
      <rect x={-60} y={-46} width={10} height={20} fill={P.grey300} />
      <rect x={-160} y={-26} width={240} height={14} fill={P.grey200} />
      <rect x={-150} y={-12} width={12} height={90} fill={P.grey200} />
      <rect x={58} y={-12} width={12} height={90} fill={P.grey200} />
    </g>
  );
}

function Lamp({ x }: { x: number }) {
  return (
    <g>
      <line x1={x} y1={-200} x2={x} y2={120} stroke={P.grey400} strokeWidth={4} />
      <path d={`M ${x - 70} 190 L ${x + 70} 190 L ${x + 40} 120 L ${x - 40} 120 Z`} fill={P.grey300} />
    </g>
  );
}

function Cabinet() {
  return (
    <Room>
      <Window x={560} y={420} w={420} h={520} blinds />
      <Shelf x={60} y={720} />
      <Shelf x={60} y={900} />
      <rect x={120} y={1080} width={180} height={140} fill={P.creamLight} stroke={P.grey400} strokeWidth={8} />
      <rect x={150} y={1110} width={120} height={80} fill={P.redSoft} />
      <Plant x={1020} />
    </Room>
  );
}

function OpenOffice() {
  return (
    <Room>
      {[-60, 330, 720].map((x) => (
        <Window key={x} x={x} y={360} w={330} h={560} />
      ))}
      <Lamp x={180} />
      <Lamp x={900} />
      {[60, 380, 700, 1020].map((x, i) => (
        <BackgroundDesk key={x} x={x} y={1240 + (i % 2) * 40} s={0.9} />
      ))}
      <rect x={L} y={1340} width={W} height={10} fill={P.grey200} />
    </Room>
  );
}

function MeetingRoom() {
  return (
    <Room wall={P.cream}>
      <rect x={230} y={430} width={620} height={380} rx={10} fill={P.grey900} />
      <rect x={250} y={450} width={580} height={340} rx={4} fill={P.grey700} />
      <rect x={300} y={500} width={220} height={16} rx={8} fill={P.redSoft} />
      <Plant x={60} />
      <Plant x={1040} />
    </Room>
  );
}

function SalesDept() {
  return (
    <Room>
      <rect x={300} y={360} width={480} height={300} rx={12} fill={P.creamLight} stroke={P.grey400} strokeWidth={8} />
      <text x={340} y={430} fontSize={44} fontWeight={800} fontFamily="Montserrat" fill={P.grey700}>
        ПЛАН ПРОДАЖ
      </text>
      <rect x={340} y={470} width={400} height={40} rx={20} fill={P.grey200} />
      <rect x={340} y={470} width={290} height={40} rx={20} fill={P.redSoft} />
      {[0, 1, 2].map((i) => (
        <rect key={i} x={340 + i * 140} y={540} width={110} height={80} rx={8} fill={P.grey200} />
      ))}
      <Lamp x={120} />
      <Lamp x={960} />
      {[80, 420, 760, 1080].map((x, i) => (
        <BackgroundDesk key={x} x={x} y={1260 + (i % 2) * 30} s={0.85} />
      ))}
    </Room>
  );
}

function BossOffice() {
  return (
    <Room wall={P.cream} floor={P.creamDark}>
      <rect x={-200} y={1130} width={W} height={470} fill={P.grey300} />
      <rect x={480} y={330} width={580} height={700} fill={P.creamLight} stroke={P.grey400} strokeWidth={10} />
      {/* силуэт города */}
      {[
        [500, 760, 90],
        [600, 640, 70],
        [680, 820, 110],
        [800, 560, 80],
        [890, 700, 100],
        [990, 780, 60],
      ].map(([x, y, w], i) => (
        <rect key={i} x={x} y={y} width={w} height={1030 - y!} fill={i % 2 ? P.grey300 : P.grey200} />
      ))}
      <line x1={770} y1={330} x2={770} y2={1030} stroke={P.grey400} strokeWidth={8} />
      {/* портрет владельца */}
      <rect x={70} y={480} width={240} height={300} fill={P.creamLight} stroke={P.red} strokeWidth={12} />
      <ellipse cx={190} cy={600} rx={70} ry={60} fill={P.grey400} />
      <path d="M 100 760 Q 190 650 280 760 Z" fill={P.grey700} />
      <Plant x={-80} />
    </Room>
  );
}

function Abstract({ t = 0 }: { t?: number }) {
  const r = 340 + Math.sin(t * 0.8) * 10;
  return (
    <g>
      <rect x={L} y={-200} width={W} height={2400} fill={P.cream} />
      {Array.from({ length: 24 }, (_, i) => (
        <line key={`v${i}`} x1={L + i * 70} y1={-200} x2={L + i * 70} y2={2200} stroke={P.creamDark} strokeWidth={3} />
      ))}
      {Array.from({ length: 34 }, (_, i) => (
        <line key={`h${i}`} x1={L} y1={-200 + i * 70} x2={R} y2={-200 + i * 70} stroke={P.creamDark} strokeWidth={3} />
      ))}
      <circle cx={760} cy={760} r={r} fill={P.creamDark} />
      <circle cx={760} cy={760} r={r * 0.55} fill="none" stroke={P.redSoft} strokeWidth={10} strokeDasharray="30 22" />
      <line x1={L} y1={FLOOR_Y} x2={R} y2={FLOOR_Y} {...soft} strokeWidth={6} />
    </g>
  );
}

function NightWindow({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  // окно спальни: ночное небо, луна, огни дома напротив; шторы по бокам
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill={P.suitLight} stroke={P.grey700} strokeWidth={10} />
      <circle cx={x + w * 0.72} cy={y + h * 0.22} r={44} fill={P.creamLight} />
      <circle cx={x + w * 0.72 + 18} cy={y + h * 0.22 - 10} r={40} fill={P.suitLight} />
      <rect x={x + 20} y={y + h * 0.55} width={w * 0.36} height={h * 0.45 - 4} fill={P.suit} />
      <rect x={x + w * 0.5} y={y + h * 0.66} width={w * 0.44} height={h * 0.34 - 4} fill={P.suit} />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={x + 44 + (i % 2) * 70} y={y + h * 0.62 + Math.floor(i / 2) * 60} width={34} height={30} fill={i === 1 ? P.redSoft : P.grey700} />
      ))}
      <line x1={x + w / 2} y1={y} x2={x + w / 2} y2={y + h} stroke={P.grey700} strokeWidth={8} />
      <path d={`M ${x - 70} ${y - 40} L ${x + 50} ${y - 40} Q ${x + 30} ${y + h / 2} ${x + 60} ${y + h + 40} L ${x - 70} ${y + h + 40} Z`} fill={P.grey500} />
      <path d={`M ${x + w + 70} ${y - 40} L ${x + w - 50} ${y - 40} Q ${x + w - 30} ${y + h / 2} ${x + w - 60} ${y + h + 40} L ${x + w + 70} ${y + h + 40} Z`} fill={P.grey500} />
      <rect x={x - 100} y={y - 60} width={w + 200} height={20} rx={10} fill={P.grey700} />
    </g>
  );
}

/** Студия GENNADY 3.0: чистый фон под инфографику; светлый кремовый или тёмный, с едва заметной геометрией. */
function Studio({ dark, t = 0 }: { dark: boolean; t?: number }) {
  const bg = dark ? P.suit : P.cream;
  const line = dark ? P.suitLight : P.creamDark;
  const drift = Math.sin(t * 0.6) * 12;
  return (
    <g>
      <rect x={L} y={-200} width={W} height={2400} fill={bg} />
      {Array.from({ length: 9 }, (_, i) => (
        <circle key={i} cx={-60 + (i % 3) * 600 + drift} cy={120 + Math.floor(i / 3) * 760} r={6} fill={line} />
      ))}
      <circle cx={980 + drift} cy={260} r={220} fill="none" stroke={line} strokeWidth={4} />
      <rect x={-120} y={1500 - drift} width={420} height={420} rx={60} fill="none" stroke={line} strokeWidth={4} transform={`rotate(12 90 ${1710 - drift})`} />
      <line x1={L} y1={FLOOR_Y} x2={R} y2={FLOOR_Y} stroke={line} strokeWidth={4} />
    </g>
  );
}

function Bedroom() {
  return (
    <Room wall={P.creamDark} floor={P.paper}>
      <NightWindow x={420} y={360} w={460} h={560} />
      {/* картина над кроватью */}
      <rect x={20} y={560} width={250} height={190} fill={P.creamLight} stroke={P.grey500} strokeWidth={10} />
      <path d="M 40 730 L 110 640 L 160 700 L 200 660 L 250 730 Z" fill={P.grey400} />
      <circle cx={210} cy={610} r={22} fill={P.redSoft} />
      {/* плинтус и ковёр */}
      <rect x={-200} y={FLOOR_Y - 18} width={W} height={18} fill={P.grey300} />
      <ellipse cx={540} cy={FLOOR_Y + 120} rx={520} ry={70} fill={P.creamDark} />
    </Room>
  );
}

function HomeOffice() {
  return (
    <Room wall={P.cream} floor={P.paper}>
      <Window x={600} y={400} w={380} h={500} />
      <Shelf x={80} y={640} />
      <rect x={110} y={820} width={200} height={260} fill={P.creamLight} stroke={P.grey400} strokeWidth={8} />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={130 + (i % 2) * 90} y={840 + Math.floor(i / 2) * 120} width={70} height={100} fill={i === 0 ? P.redSoft : P.grey200} />
      ))}
      <Plant x={1040} />
    </Room>
  );
}

export function Location({ id, t = 0 }: { id: LocationId; t?: number }) {
  switch (id) {
    case 'cabinet':
      return <Cabinet />;
    case 'openOffice':
      return <OpenOffice />;
    case 'meetingRoom':
      return <MeetingRoom />;
    case 'salesDept':
      return <SalesDept />;
    case 'bossOffice':
      return <BossOffice />;
    case 'abstract':
      return <Abstract t={t} />;
    case 'bedroom':
      return <Bedroom />;
    case 'homeOffice':
      return <HomeOffice />;
    case 'studio':
      return <Studio dark={false} t={t} />;
    case 'studioDark':
      return <Studio dark t={t} />;
  }
}

