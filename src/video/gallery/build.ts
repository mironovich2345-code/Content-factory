import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../../config/env.js';
import { CHARACTER_IDS, CHARACTERS } from '../characters/specs.js';
import { parseEpisode } from '../engine/schema.js';
import { renderStillFrame, renderVideo } from '../render.js';
import { PALETTE as P } from '../style/tokens.js';

/**
 * Сборка Character Gallery — статических материалов для визуальной приёмки:
 * листы персонажей/эмоций/поз/локаций/реквизита, кадры сцен, анимация движений, мультфильм.
 * Результат раздаётся сервером только по защищённой сессии (маршрут /gallery).
 */

export const DEMO_EPISODE = path.join(PROJECT_ROOT, 'src', 'video', 'episodes', 'ai-replacement.json');

export async function buildGallery(opts: { outDir: string; withEpisode?: boolean; demoMp4?: string; log?: (m: string) => void }): Promise<{ items: number; outDir: string }> {
  const { outDir } = opts;
  const withEpisode = Boolean(opts.withEpisode);
  const log = opts.log ?? console.log;
  mkdirSync(outDir, { recursive: true });
  interface Item { file: string; title: string; kind: 'image' | 'video' }
  const items: Item[] = [];
  const still = async (file: string, title: string, id: string, props: Record<string, unknown>, frame = 0) => {
    await renderStillFrame({ id, props, frame, out: path.join(outDir, file), scale: 0.6 });
    items.push({ file, title, kind: 'image' });
    log(`✓ ${file}`);
  };

  await still('01-cast.png', 'Персонажи', 'Sheet', { mode: 'cast' });
  for (const [i, id] of CHARACTER_IDS.entries()) {
    await still(`02-emotions-${i}-${id}.png`, `${CHARACTERS[id]!.name}: эмоции`, 'Sheet', { mode: 'emotions', character: id });
  }
  await still('03-poses-gennady.png', 'Геннадий: позы', 'Sheet', { mode: 'poses', character: 'gennady' });
  await still('04-motions-gennady.png', 'Геннадий: движения (кадр)', 'Sheet', { mode: 'motions', character: 'gennady' }, 40);
  await still('05-locations.png', 'Локации', 'Sheet', { mode: 'locations' });
  await still('06-props.png', 'Реквизит', 'Sheet', { mode: 'props' });

  const ep = parseEpisode(JSON.parse(readFileSync(DEMO_EPISODE, 'utf8')));
  const sceneShots: Array<[number, string]> = [
    [1.6, 'Хук (0–4 с): Геннадий получает письмо шефа'],
    [7.8, 'Знакомая ситуация: планёрка, коллега выслуживается'],
    [14.5, 'Конфликт: ИИ занял место Геннадия'],
    [16.6, 'Конфликт: «отчёты, которые никто не читал»'],
    [23.5, 'Поворот: ИИ «оптимизирует» шефа'],
    [27.6, 'Вывод: ИИ заменяет тех, кто с ним не работает'],
    [31.0, 'Вывод: стань незаменимым'],
    [36.5, 'Финал без подтверждённого ChatPlace: нейтральная концовка'],
  ];
  for (const [i, [sec, title]] of sceneShots.entries()) {
    await still(`07-scene-${i + 1}.png`, title, 'Episode', { episode: ep, platform: 'youtube', chatplaceConfirmed: [] }, Math.round(sec * 30));
  }
  await still('08-cta-instagram.png', 'Финал для Instagram (CTA-воронка запрещена юридическим правилом)', 'Episode', { episode: ep, platform: 'instagram' }, Math.round(36.5 * 30));
  await still('08-cta-chatplace.png', 'Стандартный CTA при подтверждённом ChatPlace (пример для Telegram)', 'Episode', { episode: ep, platform: 'telegram', chatplaceConfirmed: ['telegram'] }, Math.round(36.5 * 30));

  const motion = await renderVideo({ id: 'Sheet', props: { mode: 'motions', character: 'gennady' }, out: path.join(outDir, '09-motions-gennady.mp4') });
  items.push({ file: '09-motions-gennady.mp4', title: 'Геннадий: движения (анимация)', kind: 'video' });
  log(`✓ motions ${motion.ms} ms`);

  const demoSrc = opts.demoMp4 ?? path.join(PROJECT_ROOT, 'out', 'demo', 'ai-replacement-youtube.mp4');
  if (withEpisode) {
    await renderVideo({ id: 'Episode', props: { episode: ep, platform: 'youtube', chatplaceConfirmed: [] }, out: path.join(outDir, '10-episode-ai-replacement.mp4') });
    items.push({ file: '10-episode-ai-replacement.mp4', title: 'Демонстрационный мультфильм', kind: 'video' });
  } else if (existsSync(demoSrc)) {
    copyFileSync(demoSrc, path.join(outDir, '10-episode-ai-replacement.mp4'));
    items.push({ file: '10-episode-ai-replacement.mp4', title: 'Демонстрационный мультфильм', kind: 'video' });
  }

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Character Gallery — Геннадий</title>
  <style>body{margin:0;background:${P.cream};color:${P.ink};font-family:system-ui,sans-serif}header{padding:24px 16px;border-bottom:6px solid ${P.red}}
  h1{margin:0;font-size:22px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;padding:16px}
  figure{margin:0;background:${P.creamLight};border:2px solid ${P.grey200};border-radius:12px;padding:8px}img,video{width:100%;display:block;border-radius:8px}
  figcaption{font-size:14px;font-weight:700;padding:8px 4px 2px}</style>
  <header><h1>Character Gallery · мультвселенная Геннадия</h1><div>Визуальная приёмка CF-02. Стиль gennady-editorial-v1.</div></header>
  <main>${items.map((it) => `<figure>${it.kind === 'video' ? `<video src="${esc(it.file)}" controls playsinline preload="metadata"></video>` : `<a href="${esc(it.file)}"><img src="${esc(it.file)}" loading="lazy" alt="${esc(it.title)}"></a>`}<figcaption>${esc(it.title)}</figcaption></figure>`).join('')}</main></html>`;
  writeFileSync(path.join(outDir, 'index.html'), html);
  writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ builtAt: new Date().toISOString(), items }, null, 2));
  log(`Галерея: ${outDir} (${items.length} материалов)`);
    return { items: items.length, outDir };
  }

