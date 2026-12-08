import { describe, expect, it } from 'vitest';
import { loadEpisode } from '../src/bot/catalog.js';
import { activePhrase, expertPlacement, expertSubtitleBox } from '../src/video/engine/EpisodeVideo.js';
import { bodyOnScreen } from '../src/video/engine/faces.js';
import { rectsOverlap } from '../src/video/engine/EpisodeVideo.js';

describe('CF-06.2 безопасная зона субтитров', () => {
  const ep = loadEpisode('ai-more-work');
  it('субтитры внизу не пересекают ни лица, ни корпус героев ни в одной сцене', () => {
    let checked = 0;
    for (const sc of ep.scenes) {
      if (sc.blocks.some((x) => x.hideSubtitles)) continue; // призыв: субтитры скрыты, графика на весь кадр
      for (const line of sc.lines) {
        const p = activePhrase(line, line.t + 0.05);
        const pl = expertPlacement(ep, sc, p.text, p.start, p.end);
        expect(pl.covers, `${sc.id}: «${p.text}»`).toBe(false);
        const box = expertSubtitleBox(p.text, pl.pos);
        for (const a of sc.actors) for (const t of [p.start + 0.05, (p.start + p.end) / 2]) {
          const b = bodyOnScreen(ep, sc, a.ref, t);
          if (b && !sc.blocks.some((x) => x.hideSubtitles)) expect(rectsOverlap(b, box), `${sc.id} ${a.ref}`).toBe(false);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
  it('нижняя полоса не заходит в зону интерфейса площадок (≤1540)', () => {
    const b = expertSubtitleBox('Две строки текста\nдля проверки', 'bottom');
    expect(b.y + b.h).toBeLessThanOrEqual(1540);
  });
});
