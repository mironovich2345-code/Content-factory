import type { Materials, ScenePackage } from '../../src/gptnative/types.js';

/** Тестовые материалы и ручной «ответ GPT» (НЕ ответ модели): проверяет конвейер без платных запросов. */
export const MOCK_MATERIALS: Materials = {
  title: 'Запрос из четырёх частей (тест)',
  fps: 30,
  look: 'chibi',
  totalSec: 6,
  lines: [
    { id: 'l1', text: 'Хороший запрос к ИИ состоит из четырёх частей.', actor: 'gennady', startSec: 0.2, durSec: 2.6, phrases: [{ text: 'Хороший запрос к ИИ', at: 0 }, { text: 'состоит из четырёх частей.', at: 1.2 }] },
    { id: 'l2', text: 'Роль, задача, материал и формат.', actor: 'gennady', startSec: 3.2, durSec: 2.5 },
  ],
};

const SCENE_A = `import React from 'react';
import { interpolate } from 'remotion';
import { Stage, Location, Gennady, Prop, useScene, easeOutBack, PALETTE } from '@cf/kit';

export default function Scene() {
  const s = useScene();
  const pop = easeOutBack(Math.min(1, s.t / 0.5));
  const x = interpolate(s.t, [0, 1.2], [200, 540], { extrapolateRight: 'clamp' });
  return (
    <Stage>
      <Location id="cabinet" />
      <Prop type="laptop" x={760} y={1500} scale={1.1 * pop} />
      <Gennady x={x} y={1560} scale={0.9} emotion="confident" pose="explain" walking={s.t < 1.2} />
      <text x={540} y={420} textAnchor="middle" fontSize={84} fontWeight={800} fill={PALETTE.red}>{s.t > 1.2 ? '4 части' : ''}</text>
    </Stage>
  );
}
`;
const SCENE_B = `import React from 'react';
import { Stage, Location, Gennady, useScene, easeInOut, PALETTE } from '@cf/kit';

const PARTS = ['Роль', 'Задача', 'Материал', 'Формат'];
export default function Scene() {
  const s = useScene();
  return (
    <Stage>
      <Location id="abstract" />
      {PARTS.map((p, i) => {
        const k = easeInOut((s.t - 0.4 * i) / 0.4);
        return (
          <g key={p} transform={'translate(540 ' + (560 + i * 150) + ') scale(' + k + ')'}>
            <rect x={-300} y={-55} width={600} height={110} rx={28} fill={PALETTE.creamLight} stroke={PALETTE.ink} strokeWidth={7} />
            <text x={0} y={22} textAnchor="middle" fontSize={64} fontWeight={800} fill={PALETTE.ink}>{p}</text>
          </g>
        );
      })}
      <Gennady x={540} y={1560} scale={0.85} emotion="pleased" pose="point" />
    </Stage>
  );
}
`;

export const MOCK_PACKAGE: ScenePackage = {
  scenes: [
    { id: 'hook', startSec: 0, durationSec: 3, text: MOCK_MATERIALS.lines[0]!.text, subtitlePos: 'bottom', component: SCENE_A, assets: ['gennady', 'laptop', 'cabinet'], actions: [{ t: 0, what: 'Геннадий выходит к ноутбуку' }] },
    { id: 'parts', startSec: 3, durationSec: 3, text: MOCK_MATERIALS.lines[1]!.text, subtitlePos: 'top', component: SCENE_B, assets: ['gennady'], actions: [{ t: 0.4, what: 'карточки появляются по очереди' }] },
  ],
};

/** Управляемые «ответы» планировщика и проверки плана (не модель): по реальным репликам материалов. */
export const mockPlanFor = (m: Materials) => ({ items: m.lines.map((l) => ({ lineId: l.id, action: 'показывает на предмет', objects: ['gennady', 'laptop'], example: 'наглядный пример по содержанию реплики', composition: 'герой слева, предмет справа', startSec: l.startSec, endSec: l.startSec + l.durSec })) });
export const MOCK_PLAN_CHECK_OK = { score: 92, mismatches: [] as unknown[] };
