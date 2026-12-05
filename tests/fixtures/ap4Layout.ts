import { loadEpisode } from '../../src/bot/catalog.js';
import { Block } from '../../src/video/engine/schema.js';

// Реконструкция ошибок j27 по журналу Railway. Исходная раскадровка p24 недоступна.
export function ap4LayoutFixture() {
  const episode = loadEpisode('ai-more-work');
  const samples = [
    { index: 0, id: '01-s1-hook', blockId: 'main', x: 130, y: 430, w: 900, h: 320, line: 'Хороший запрос к ИИ состоит из четырёх частей.', text: 'Запрос из четырёх частей' },
    { index: 5, id: '03-s3-cause', blockId: 'title', x: 540, y: 640, w: 880, h: 105, line: 'Если не дать материал и формат, ИИ додумывает детали.', text: 'Без материала и формата ИИ угадывает, что вы имели в виду' },
    { index: 9, id: '07-s7-conclusion', blockId: 'h', x: 540, y: 860, w: 890, h: 110, line: 'Начни с роли и задачи, затем добавь материал и формат.', text: 'Четыре части запроса: роль, задача, материал и формат ответа' },
  ];
  for (const { index, id, blockId, x, y, w, h, text, line } of samples) {
    const scene = episode.scenes[index]!;
    scene.id = id;
    if (scene.lines[0]) {
      scene.lines[0].text = line;
      delete scene.lines[0].phrases;
      delete scene.lines[0].accents;
    }
    const firstCamera = scene.camera[0]!;
    scene.camera = [firstCamera, { ...firstCamera, t: scene.duration / 2, zoom: firstCamera.zoom * 0.98 }];
    scene.blocks = [Block.parse({ id: blockId, type: 'headline', t: 0, x, y, w, h, text, anim: 'fade' })];
  }
  return { episode, samples };
}
