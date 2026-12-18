import { readFileSync, writeFileSync } from 'node:fs';
import { preflight } from '../mg/preflight.js';
import { layout } from '../mg/model.js';
import { accents } from '../mg/presets.js';
import { inspectScene } from '../qc/scene.js';
import { Config } from '../qc/config.js';
const a = {
  kind: 'button',
  id: 'a',
  x: 100,
  y: 500,
  w: 250,
  h: 160,
  enter: 0,
  text: 'Файл',
  fill: '#EEEEFF',
};
const b = { ...a, id: 'b', x: 710, text: 'Папка' };
const c = { ...a, id: 'c', x: 390, y: 1200, text: 'Фокус' };
const raw = {
  duration: 4,
  items: [a, b, c],
  cursor: {
    x: 100,
    y: 100,
    events: [
      { t: 0, dur: 0.5, target: 'a' },
      { t: 1, dur: 2, action: 'drag', from: 'a', target: 'b' },
    ],
  },
  motion: { events: [{ type: 'focus', t: 1, dur: 2, targets: ['c'], strength: 1 }] },
};
const dir = 'r2/stress/probes/';
writeFileSync(dir + 'focus-drag.json', JSON.stringify(raw, null, 2));
const layer = preflight(raw);
const samples = [30, 59, 60, 61, 90].map((f) => {
  const t = f / 30;
  return { frame: f, drag: layout(layer, t).drag, opacity: accents(layer, layer.items[0]!, t).opacity };
});
const store = (key: string, data: unknown) =>
  writeFileSync(dir + key + '.json', JSON.stringify(data, null, 2) + '\n');
store('focus-drag-result', { samples, issues: inspectScene(raw, Config.parse({})).issues });
const path = 'r2/stress/scenes/';
const text = JSON.parse(readFileSync(path + '24-fonts.json', 'utf8'));
store('wide', { duration: 3, items: [{ ...text.items.find((n: { id: string }) => n.id === 'row1'), t: 0 }] });
const narrow = JSON.parse(readFileSync(path + '26-seats.json', 'utf8'));
store('padding', {
  duration: 3,
  items: [{ ...narrow.items.find((n: { id: string }) => n.id === 'seat69'), t: 0 }],
});
for (const key of ['wide', 'padding']) {
  const scene = JSON.parse(readFileSync(dir + key + '.json', 'utf8'));
  store(key + '-result', inspectScene(scene, Config.parse({})));
}
