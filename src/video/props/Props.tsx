import { PALETTE as P, STROKE } from '../style/tokens.js';

/**
 * Реквизит. Каждый предмет — чистая функция параметров, начало координат — центр основания.
 * Размеры в пикселях кадра 1080×1920 при scale = 1.
 */

const line = { stroke: P.ink, strokeWidth: STROKE.main, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
const thin = { stroke: P.ink, strokeWidth: STROKE.thin, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

export const PROP_TYPES = ['laptop', 'phone', 'desk', 'chair', 'documents', 'money', 'chart', 'crm', 'message', 'clock', 'coffee', 'whiteboard'] as const;
export type PropType = (typeof PROP_TYPES)[number];

export const PROP_LABEL_RU: Record<PropType, string> = {
  laptop: 'ноутбук',
  phone: 'телефон',
  desk: 'рабочий стол',
  chair: 'кресло',
  documents: 'документы',
  money: 'деньги',
  chart: 'график',
  crm: 'CRM',
  message: 'сообщение',
  clock: 'часы',
  coffee: 'чашка кофе',
  whiteboard: 'доска для презентаций',
};

export interface PropParams {
  /** Текст (сообщение, заголовок CRM, доска). */
  text?: string;
  /** Значения графика (0…1) или прогресс анимации. */
  values?: number[];
  /** 0…1: прогресс внутренней анимации (рост графика, стрелки часов). */
  progress?: number;
  /** Тревожное состояние (красный экран ошибки и т. п.). */
  alert?: boolean;
  /** Время, с (для мелкой анимации: пар над кофе, мигание). */
  t?: number;
}

function Laptop({ alert, t = 0, text }: PropParams) {
  const blink = Math.floor(t * 2) % 2 === 0;
  return (
    <g>
      <path d="M -150 -20 L 150 -20 L 172 0 L -172 0 Z" fill={P.grey300} {...line} />
      <rect x={-136} y={-220} width={272} height={200} rx={14} fill={P.grey900} {...line} />
      <rect x={-118} y={-202} width={236} height={164} rx={6} fill={alert ? P.red : P.creamLight} />
      {alert ? (
        <g>
          <path d="M 0 -176 L 36 -110 L -36 -110 Z" fill={P.creamLight} {...thin} />
          <rect x={-3} y={-160} width={6} height={30} fill={P.ink} />
          <circle cx={0} cy={-120} r={4} fill={P.ink} />
          <text x={0} y={-62} textAnchor="middle" fontSize={26} fontWeight={800} fontFamily="Montserrat" fill={P.creamLight}>
            {text ?? 'ОШИБКА'}
          </text>
        </g>
      ) : (
        <g>
          <rect x={-96} y={-182} width={120} height={14} rx={7} fill={P.red} />
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={-96} y={-150 + i * 24} width={150 - i * 22} height={10} rx={5} fill={P.grey300} />
          ))}
          {blink && <rect x={-96 + (150 - 3 * 22) + 8} y={-80} width={6} height={14} fill={P.ink} />}
        </g>
      )}
    </g>
  );
}

function Phone({ alert }: PropParams) {
  return (
    <g>
      <rect x={-50} y={-200} width={100} height={200} rx={18} fill={P.ink} />
      <rect x={-40} y={-186} width={80} height={170} rx={10} fill={alert ? P.red : P.creamLight} />
      <rect x={-28} y={-166} width={56} height={10} rx={5} fill={alert ? P.creamLight : P.red} />
      {[0, 1, 2].map((i) => (
        <rect key={i} x={-28} y={-140 + i * 22} width={48 - i * 8} height={8} rx={4} fill={alert ? P.redSoft : P.grey300} />
      ))}
    </g>
  );
}

function Desk(_p: PropParams) {
  return (
    <g>
      <rect x={-330} y={-250} width={660} height={36} rx={8} fill={P.creamDark} {...line} />
      <rect x={-300} y={-214} width={600} height={214} fill={P.paper} {...line} />
      <rect x={140} y={-190} width={130} height={70} rx={6} fill={P.creamDark} {...thin} />
      <rect x={140} y={-110} width={130} height={70} rx={6} fill={P.creamDark} {...thin} />
      <line x1={190} y1={-156} x2={220} y2={-156} {...thin} />
      <line x1={190} y1={-76} x2={220} y2={-76} {...thin} />
    </g>
  );
}

function Chair(_p: PropParams) {
  return (
    <g>
      <rect x={-130} y={-560} width={260} height={330} rx={60} fill={P.grey900} {...line} />
      <rect x={-140} y={-250} width={280} height={60} rx={24} fill={P.grey900} {...line} />
      <line x1={0} y1={-190} x2={0} y2={-50} {...line} strokeWidth={14} />
      <path d="M -110 -20 L 110 -20 M 0 -50 L -100 -20 M 0 -50 L 100 -20" {...line} fill="none" />
      <circle cx={-110} cy={-8} r={12} fill={P.ink} />
      <circle cx={110} cy={-8} r={12} fill={P.ink} />
    </g>
  );
}

function Documents({ t = 0 }: PropParams) {
  return (
    <g>
      {[2, 1, 0].map((i) => (
        <g key={i} transform={`translate(${i * 14 - 14} ${-i * 10}) rotate(${(i - 1) * 4 + Math.sin(t + i) * 0.5})`}>
          <rect x={-90} y={-230} width={180} height={230} rx={6} fill={i === 0 ? P.creamLight : P.cream} {...line} />
          {i === 0 && (
            <g>
              <rect x={-64} y={-200} width={90} height={12} rx={6} fill={P.red} />
              {[0, 1, 2, 3, 4].map((k) => (
                <rect key={k} x={-64} y={-170 + k * 26} width={128 - (k % 2) * 30} height={9} rx={4.5} fill={P.grey300} />
              ))}
            </g>
          )}
        </g>
      ))}
    </g>
  );
}

function Money(_p: PropParams) {
  return (
    <g>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(0 ${-i * 34})`}>
          <rect x={-120} y={-34} width={240} height={34} rx={6} fill={P.creamDark} {...line} />
          <rect x={-30} y={-34} width={60} height={34} fill={P.red} {...thin} />
        </g>
      ))}
      <g transform="translate(0 -150)">
        <circle cx={0} cy={-60} r={60} fill={P.creamLight} {...line} />
        <text x={0} y={-38} textAnchor="middle" fontSize={64} fontWeight={800} fontFamily="Montserrat" fill={P.ink}>
          ₽
        </text>
      </g>
    </g>
  );
}

function Chart({ values = [0.3, 0.5, 0.45, 0.7, 0.9], progress = 1, alert }: PropParams) {
  const w = 420;
  const h = 300;
  const n = values.length;
  const bw = (w - 40) / n - 16;
  return (
    <g>
      <rect x={-w / 2} y={-h - 30} width={w} height={h + 30} rx={16} fill={P.creamLight} {...line} />
      <line x1={-w / 2 + 30} y1={-34} x2={w / 2 - 20} y2={-34} {...thin} />
      {values.map((v, i) => {
        const bh = Math.max(4, v * (h - 60) * Math.min(1, Math.max(0, progress * n - i)));
        const last = i === n - 1;
        return <rect key={i} x={-w / 2 + 40 + i * (bw + 16)} y={-34 - bh} width={bw} height={bh} rx={6} fill={last ? (alert ? P.red : P.red) : alert ? P.grey400 : P.grey700} {...thin} />;
      })}
      {alert && <path d={`M ${-w / 2 + 50} ${-h + 10} L ${w / 2 - 40} -60`} stroke={P.red} strokeWidth={10} strokeLinecap="round" fill="none" />}
    </g>
  );
}

function Crm({ text = 'CRM: ЛИДЫ', alert, progress = 1 }: PropParams) {
  const rows = ['Иванов — звонок', 'ООО «Вектор» — счёт', 'Петрова — встреча', 'Новый лид'];
  return (
    <g>
      <rect x={-250} y={-380} width={500} height={380} rx={18} fill={P.creamLight} {...line} />
      <rect x={-250} y={-380} width={500} height={64} rx={18} fill={P.ink} />
      <rect x={-250} y={-336} width={500} height={20} fill={P.ink} />
      <circle cx={-216} cy={-348} r={8} fill={P.red} />
      <circle cx={-190} cy={-348} r={8} fill={P.grey400} />
      <text x={-160} y={-338} fontSize={28} fontWeight={800} fontFamily="Montserrat" fill={P.creamLight}>
        {text}
      </text>
      {rows.map((r, i) => {
        const vis = Math.min(1, Math.max(0, progress * rows.length - i));
        const bad = alert && i % 2 === 1;
        return (
          <g key={i} opacity={vis}>
            <rect x={-224} y={-296 + i * 70} width={448} height={56} rx={10} fill={bad ? P.redSoft : P.cream} {...thin} />
            <circle cx={-196} cy={-268 + i * 70} r={12} fill={bad ? P.red : P.grey700} />
            <text x={-170} y={-259 + i * 70} fontSize={24} fontWeight={600} fontFamily="Montserrat" fill={P.ink}>
              {bad ? 'Ошибка: дубликат' : r}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function wrapText(text: string, maxChars: number): string[] {
  // перенос только по обычным пробелам: неразрывный пробел (\u00a0) удерживает слова вместе («НА ИИ»)
  const words = text.split(/[ \t\n]+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if ([...cand].length <= maxChars) cur = cand;
    else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function Message({ text = 'Где мой заказ?', alert }: PropParams) {
  const lines = wrapText(text, 18);
  const h = 40 + lines.length * 40;
  return (
    <g>
      <path d={`M -220 ${-h - 30} L 220 ${-h - 30} Q 240 ${-h - 30} 240 ${-h - 10} L 240 -50 Q 240 -30 220 -30 L -120 -30 L -170 10 L -160 -30 L -220 -30 Q -240 -30 -240 -50 L -240 ${-h - 10} Q -240 ${-h - 30} -220 ${-h - 30} Z`} fill={alert ? P.red : P.creamLight} {...line} />
      {lines.map((l, i) => (
        <text key={i} x={0} y={-h - 30 + 58 + i * 40} textAnchor="middle" fontSize={32} fontWeight={800} fontFamily="Montserrat" fill={alert ? P.creamLight : P.ink}>
          {l}
        </text>
      ))}
    </g>
  );
}

function Clock({ progress = 0, t = 0 }: PropParams) {
  const minute = (progress * 360 + t * 40) % 360;
  const hour = (progress * 30 + t * 3.3) % 360;
  return (
    <g transform="translate(0 -110)">
      <circle cx={0} cy={0} r={110} fill={P.creamLight} {...line} />
      {Array.from({ length: 12 }, (_, i) => (
        <line key={i} x1={0} y1={-92} x2={0} y2={-78} {...thin} transform={`rotate(${i * 30})`} />
      ))}
      <line x1={0} y1={0} x2={0} y2={-56} {...line} transform={`rotate(${hour})`} />
      <line x1={0} y1={0} x2={0} y2={-82} stroke={P.red} strokeWidth={6} strokeLinecap="round" transform={`rotate(${minute})`} />
      <circle cx={0} cy={0} r={9} fill={P.ink} />
    </g>
  );
}

function Coffee({ t = 0 }: PropParams) {
  const steam = (k: number) => `M ${-20 + k * 20} -130 q ${10 + Math.sin(t * 3 + k) * 8} -20 0 -40 q ${-10} -20 0 -40`;
  return (
    <g>
      {[0, 1, 2].map((k) => (
        <path key={k} d={steam(k)} fill="none" stroke={P.grey400} strokeWidth={6} strokeLinecap="round" opacity={0.8} />
      ))}
      <path d="M -60 -120 L 60 -120 L 50 -10 Q 48 0 36 0 L -36 0 Q -48 0 -50 -10 Z" fill={P.creamLight} {...line} />
      <path d="M 58 -96 Q 100 -96 96 -62 Q 92 -34 54 -38" fill="none" {...line} />
      <rect x={-56} y={-92} width={112} height={18} fill={P.red} />
    </g>
  );
}

function Whiteboard({ text = 'ПЛАН', values = [0.4, 0.7, 0.55, 0.9], progress = 1 }: PropParams) {
  return (
    <g>
      <line x1={-240} y1={-80} x2={-260} y2={0} {...line} />
      <line x1={240} y1={-80} x2={260} y2={0} {...line} />
      <rect x={-300} y={-560} width={600} height={480} rx={12} fill={P.creamLight} {...line} />
      <text x={-260} y={-490} fontSize={44} fontWeight={800} fontFamily="Montserrat" fill={P.ink}>
        {text}
      </text>
      <rect x={-260} y={-470} width={120} height={10} rx={5} fill={P.red} />
      <path
        d={values
          .map((v, i) => `${i === 0 ? 'M' : 'L'} ${-240 + i * (480 / (values.length - 1))} ${-140 - v * 260 * Math.min(1, progress * values.length - i + 1 > 0 ? 1 : 0)}`)
          .join(' ')}
        fill="none"
        stroke={P.red}
        strokeWidth={10}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={1400}
        strokeDashoffset={1400 * (1 - Math.min(1, progress))}
      />
      <line x1={-260} y1={-130} x2={260} y2={-130} {...thin} />
    </g>
  );
}

export function Prop({ type, ...params }: PropParams & { type: PropType }) {
  switch (type) {
    case 'laptop':
      return <Laptop {...params} />;
    case 'phone':
      return <Phone {...params} />;
    case 'desk':
      return <Desk {...params} />;
    case 'chair':
      return <Chair {...params} />;
    case 'documents':
      return <Documents {...params} />;
    case 'money':
      return <Money {...params} />;
    case 'chart':
      return <Chart {...params} />;
    case 'crm':
      return <Crm {...params} />;
    case 'message':
      return <Message {...params} />;
    case 'clock':
      return <Clock {...params} />;
    case 'coffee':
      return <Coffee {...params} />;
    case 'whiteboard':
      return <Whiteboard {...params} />;
  }
}
