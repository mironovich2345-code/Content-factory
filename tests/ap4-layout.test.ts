import { describe, expect, it } from 'vitest';
import { explainFailure } from '../src/bot/worker.js';
import { prepareVisualLayout, repairVisualLayout, visualLayoutProblems } from '../src/qc/visualLayout.js';
import { faceOnScreen } from '../src/video/engine/faces.js';
import { ap4LayoutFixture } from './fixtures/ap4Layout.js';

describe('компоновка j27 / ap4', () => {
  it('устраняет три ошибки из production-лога, не меняя реплики, текст и тайминг', () => {
    const { episode, samples } = ap4LayoutFixture();
    const before = structuredClone(episode);
    expect(visualLayoutProblems(episode)).toEqual(expect.arrayContaining([
      '01-s1-hook: блок main выходит за безопасную зону',
      '03-s3-cause: title — строки не помещаются по высоте',
      '07-s7-conclusion: h — строки не помещаются по высоте',
    ]));
    const fixed = repairVisualLayout(episode);
    expect(visualLayoutProblems(fixed)).toEqual([]);
    expect(episode).toEqual(before);
    expect(fixed.scenes.map((s) => [s.duration, s.lines])).toEqual(episode.scenes.map((s) => [s.duration, s.lines]));
    for (const { index, blockId, text } of samples) expect(fixed.scenes[index]!.blocks[0]).toMatchObject({ id: blockId, text, t: 0 });
    expect(repairVisualLayout(fixed)).toEqual(fixed);
  });

  it('упрощает переполненный кадр с крупным планом, сохраняя ведущего и текст', () => {
    const { episode, samples } = ap4LayoutFixture();
    const scene = episode.scenes[samples[0]!.index]!;
    scene.camera = [{ t: 0, x: 540, y: 960, zoom: 1, rotate: 0, shake: 0 }];
    const actor = scene.actors[0]!;
    actor.track = [{ t: 0, x: 540, y: 1850, scale: 2.5 }];
    const head = faceOnScreen(episode, scene, actor.ref, 0)!;
    scene.camera[0] = { ...scene.camera[0]!, x: head.x, y: head.y, zoom: 3 };
    const fixed = prepareVisualLayout(episode, 'до озвучки').scenes[0]!;
    expect(fixed.camera[0]?.zoom).toBe(1);
    expect(fixed.actors.map((a) => a.ref)).toEqual(scene.actors.map((a) => a.ref));
    expect(fixed.lines).toEqual(scene.lines);
    expect(fixed.blocks[0]?.text).toBe(scene.blocks[0]?.text);
  });

  it('выдаёт сцену и элемент при неисправимом переполнении до озвучки', () => {
    const { episode } = ap4LayoutFixture();
    episode.scenes[0]!.blocks[0]!.text = 'Ш'.repeat(95);
    try {
      prepareVisualLayout(episode, 'до озвучки');
      throw new Error('проверка должна была остановить выпуск');
    } catch (error) {
      expect(explainFailure(error, 10)).toMatchObject({
        kind: 'visual-layout',
        reason: expect.stringContaining('01-s1-hook: main — строка шире блока'),
      });
    }
  });
});
