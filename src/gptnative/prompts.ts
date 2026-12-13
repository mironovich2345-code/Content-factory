import { EMOTIONS } from '../video/rig/emotions.js';
import { POSES } from '../video/rig/poses.js';
import { PROP_TYPES, PROP_LABEL_RU } from '../video/props/Props.js';
import { LOCATIONS, LOCATION_LABEL_RU } from '../video/locations/Locations.js';
import { CHARACTER_IDS } from '../video/characters/specs.js';
import { safeZoneBrief } from '../video/engine/safeZones.js';
import { SCENE_COMPONENT_MAX, SCENE_COMPONENT_MIN, SCENE_COUNT_MAX, type Critique, type Materials, type Plan, type PlanCheck, type SceneDef } from './types.js';
import type { Universe } from './universe.js';

/** Параметры первой демонстрационной вселенной (Геннадий) — используются по умолчанию. */
export const GENNADY_PARTS = {
  brief: 'вертикальных мультфильмов с котом Геннадием (офисный эксперт) для сотрудников компаний',
  criticBrief: 'вертикальных мультфильмов с котом Геннадием',
  kitHero: 'Gennady',
};
type UniverseParts = Pick<Universe, 'brief' | 'criticBrief' | 'kitHero' | 'kitDocs'>;

/**
 * CF-09: промпты GPT-режиссёра, GPT-критика и GPT-редактора. Статическая часть (инструкции и документация набора) —
 * ОДИНАКОВАЯ во всех запросах, чтобы работал кеш входных токенов; переменная часть (сценарий, дефекты) — в input.
 */

export const KIT_DOCS = `# Набор для анимации (единственный разрешённый API)
Каждая сцена — TSX-файл с ОДНИМ \`export default function Scene()\`. Разрешены только импорты из 'react', 'remotion' и '@cf/kit'.
Кадр 1080×1920 (вертикальный), 30 к/с. Рисуй в SVG внутри <Stage>…</Stage>; время сцены — useScene().t (секунды от начала сцены).

## @cf/kit
- <Stage background?>{svg-элементы}</Stage> — холст сцены.
- <Location id="${LOCATIONS[0]}" /> — фон-локация. Доступны: ${LOCATIONS.map((l) => `${l} (${LOCATION_LABEL_RU[l]})`).join(', ')}. Пол на y=1600 (FLOOR_Y).
- <Gennady x y scale emotion pose facing talking lookX lookY headTurn walking rotate opacity character /> — персонаж библиотеки, внешность НЕ придумывать заново.
  x,y — точка между ступнями; scale ≈ 0.7–1.0 (рост ≈ 760·scale px); facing 1 вправо, −1 влево; talking по умолчанию включается по репликам сцены;
  emotion: ${EMOTIONS.join(' | ')};
  pose: ${POSES.join(' | ')};
  character: ${CHARACTER_IDS.join(' | ')} (по умолчанию gennady — это главный герой, серый кот в чёрном костюме с красным галстуком).
- <Camera zoom0 zoom1 x0 y0 x1 y1 t0 t1>…</Camera> — виртуальная камера внутри <Stage>: оборачивает всю сцену; zoom 1…1.6 (1 — общий план, 1.3–1.5 — крупный), (x,y) — точка фокуса; от (zoom0,x0,y0) к (zoom1,x1,y1) за время сцены. Наезд: zoom0=1, zoom1=1.35; отъезд — наоборот; панорама — меняй x0→x1.
- <Prop type x y scale rotate opacity text values progress alert lit /> — реквизит (x,y — центр основания). type: ${PROP_TYPES.map((p) => `${p} (${PROP_LABEL_RU[p]})`).join(', ')}.
- useScene() → { t, frame, progress, duration, fps, lines:[{id,text,actor,t,d}], line, speaking(actor?) } — реплики и их точное время в секундах от начала сцены.
- Хелперы: clamp01, lerp, easeInOut, easeOutBack; константы PALETTE (cream, creamLight, ink, red, grey…), SAFE_ZONE, FRAME, FLOOR_Y, FONT_FAMILY ('Montserrat', жирный 800 для текста).
- Из 'remotion': interpolate, spring, Easing, useCurrentFrame, useVideoConfig, AbsoluteFill, Sequence.
Свои объекты (предметы, стрелки, схемы, письма, чаты, графики) рисуй SVG-примитивами: rect, circle, path, g, text, line; анимируй от useScene().t.

## Запрещено (код проверяется статически и исполняется в изоляции без сети)
Любые другие импорты; fetch, window, document, eval, Function, process, setTimeout, Date, Math.random; внешние картинки/URL/data:, теги script/img/image/a/use/foreignObject;
обработчики on*, динамический доступ к свойствам по строке, while-циклы. Время — только useScene().`;

export const directorInstructions = (u: UniverseParts): string => `Ты — режиссёр-аниматор ${u.brief}.
Ты сам придумываешь раскадровку и пишешь исполняемую анимацию (React/SVG) для каждой сцены. Шаблонов поз и сцен нет — ты свободен в замысле.

Требования к результату:
1. Озвучка и сценарий УТВЕРЖДЕНЫ и неизменны: каждая реплика звучит в заданное время. Сцены должны подряд покрывать весь ролик без разрывов: startSec первой сцены = 0, каждая следующая начинается там, где закончилась предыдущая, последняя заканчивается в totalSec. Границы сцен ставь на границах реплик или в паузах. В поле text — реплики сцены дословно.
2а. Крупность и камера: чередуй общий, средний и крупный планы (три одинаковых подряд — нельзя); не менее трети сцен — с движением камеры (<Camera>: наезд, отъезд, панорама). Герой ВЗАИМОДЕЙСТВУЕТ с предметами (берёт, показывает, двигает, печатает), а не стоит рядом.
2б. Смысл реплики показывай наглядно: объект/пример, о котором говорят, появляется в кадре крупно и виден без звука.
2. Это динамичный мультфильм, а не слайды: главный герой действует (идёт, берёт предметы, показывает, реагирует), предметы двигаются и взаимодействуют, смена кадра каждые 3–7 секунд. Минимум текстовых карточек: смысл показывай наглядным примером (письмо, чат, схема, предмет, до/после), короткие подписи допустимы.
3. Визуал синхронизирован с речью: объект появляется тогда, когда о нём говорят (используй lines[].t из useScene()).
4. Узнаваемость: ${u.kitHero} из набора, фирменная палитра PALETTE, шрифт FONT_FAMILY. Не рисуй персонажа заново.
5. Субтитры рисует система (не рисуй их сам): для каждой сцены выбери subtitlePos — bottom, top или middle — туда, где они не закрывают лицо главного героя, ключевой предмет или текст. Не размещай лицо, ключевой предмет и текст в полосе субтитров выбранной позиции (bottom — нижние ≈ 300 px безопасной зоны, top — y≈230–430, middle — y≈980–1180); если важное внизу — ставь субтитры вверху, и наоборот. Камера на субтитры не влияет.
6. Безопасные зоны и геометрия:
${safeZoneBrief()}
   Весь важный текст и лицо главного героя — внутри безопасной зоны. Текст в карточках — не мельче 44 px, строки внутри карточек не выходят за рамки.
7. Код компактный (до ~2500 символов на сцену), без комментариев, чистый и исполнимый: ошибка в одной сцене ломает рендер.
7а. Поле component каждой сцены — ПОЛНЫЙ код TSX (один \`export default function Scene()\`), от ${SCENE_COMPONENT_MIN} до ${SCENE_COMPONENT_MAX} символов: пустой, короткий («заглушка») или обрезанный компонент недопустим. id сцены — латиницей, строчная первая буква, до 31 символа; сцен от 1 до ${SCENE_COUNT_MAX}; ответ — один валидный JSON без пояснений вне него.
8. assets — список используемых ресурсов набора (персонажи, prop-типы, location-id); actions — 2–6 ключевых действий с временем t (с, от начала сцены).

Если дан режиссёрский план, строй сцены СТРОГО по нему: каждая реплика раскрывается указанным действием, объектами и наглядным примером, в указанных таймингах.
Ответ — строго JSON по схеме. Рассуждай кратко, не пересказывай задание.

${u.kitDocs}`;

export const criticInstructions = (u: UniverseParts): string => `Ты — строгий выпускающий редактор ${u.criticBrief}. Тебе даны кадры ролика с таймкодами и сценой, утверждённый текст речи и точные координаты безопасных зон. Звук ты не слышишь; озвучка утверждена и не оценивается.
Оцени визуал: соответствие графики речи в этот момент, читаемость, перекрытия (лицо главного героя, предметы, текст), обрезание, безопасные зоны, динамику и разнообразие, наглядность примеров, узнаваемость и целостность персонажа, ощущение мультфильма (а не слайдов).
${safeZoneBrief()}
Субтитры рисует система и они заведомо в безопасной зоне; замечай только их перекрытие значимых объектов.
Верни JSON: score 0–100; verdict accept только при score ≥ 88 и без critical/major; defects — только реальные проблемы, видимые на присланных кадрах: sceneId (id сцены), at (секунда ролика), severity (critical|major|minor), problem (одна фраза), fix (конкретно, что изменить в сцене). Не более 8 замечаний, однотипные объединяй. summary — до 300 символов. Если дана предыдущая версия, проверь: устранены ли её дефекты и нет ли регрессий (ухудшений) относительно неё. Не выдумывай то, чего нет на кадрах.`;

export const editorInstructions = (u: UniverseParts): string => `Ты — режиссёр-аниматор. Тебе даны ТОЛЬКО проблемные сцены мультфильма (их исходный код TSX и тайминги реплик) и список дефектов. Перепиши эти сцены так, чтобы устранить дефекты; можно полностью заменить сцену, если это лучше. Остальные сцены не трогай и не возвращай.
Сохрани для каждой возвращаемой сцены id, startSec, durationSec и text без изменений: озвучка и сценарий неизменны. Сохрани узнаваемость главного героя и фирменный стиль. Соблюдай те же ограничения кода и безопасные зоны.
Ответ — JSON по схеме: scenes только с исправленными сценами.

${u.kitDocs}`;

export function directorInput(m: Materials, referenceNote?: string, plan?: Plan): string {
  return [
    `Название: ${m.title}`,
    `Образ главного героя: ${m.look}. Длительность ролика totalSec = ${m.totalSec.toFixed(2)} с.`,
    'Реплики (утверждены; start/dur в секундах от начала ролика; phrases — фразы субтитров со смещением):',
    ...m.lines.map((l) => `- ${l.id} [${l.startSec.toFixed(2)}–${(l.startSec + l.durSec).toFixed(2)}] ${l.actor}: ${l.text}${l.phrases?.length ? ` | фразы: ${l.phrases.map((p) => `${p.at.toFixed(2)}:«${p.text}»`).join(' ')}` : ''}`),
    ...(referenceNote ? [referenceNote] : []),
    ...(plan ? ['Режиссёрский план (утверждён, следуй ему):', planText(plan)] : []),
    'Верни пакет сцен.',
  ].join('\n');
}

export function editorInput(m: Materials, scenes: SceneDef[], defects: Critique['defects'], extraErrors: Record<string, string[]> = {}): string {
  return [
    `Ролик: ${m.title}. Образ: ${m.look}.`,
    'Проблемные сцены (исходный код):',
    ...scenes.map((s) => `### ${s.id} [${s.startSec.toFixed(2)}–${(s.startSec + s.durationSec).toFixed(2)}] subtitlePos=${s.subtitlePos}\nТекст: ${s.text}\nРеплики: ${m.lines.filter((l) => l.startSec >= s.startSec - 1e-6 && l.startSec < s.startSec + s.durationSec - 1e-6).map((l) => `${l.id}@${(l.startSec - s.startSec).toFixed(2)}+${l.durSec.toFixed(2)}`).join(', ')}\n\`\`\`tsx\n${s.component}\n\`\`\``),
    'Дефекты:',
    ...defects.map((d) => `- ${d.sceneId} @${d.at.toFixed(1)}с [${d.severity}] ${d.problem} → ${d.fix}`),
    ...Object.entries(extraErrors).map(([id, e]) => `- ${id} [critical] технические ошибки кода: ${e.join('; ')}`),
    'Верни исправленные сцены.',
  ].join('\n');
}

export function criticInput(m: Materials, frames: { t: number; sceneId: string }[], transcript: string, geometry: string, previous?: { v: number; score: number; defects: Critique['defects'] }): string {
  return [
    `Ролик: ${m.title}; длительность ${m.totalSec.toFixed(1)} с.`,
    'Кадры по порядку (вместе с изображениями): ' + frames.map((f, i) => `${i + 1}) t=${f.t.toFixed(1)} с, сцена ${f.sceneId}`).join('; '),
    `Утверждённая речь (озвучка): ${transcript}`,
    geometry,
    ...(previous ? [`Предыдущая версия v${previous.v}: оценка ${previous.score}; её дефекты: ${previous.defects.map((d) => `${d.sceneId}@${d.at.toFixed(1)} [${d.severity}] ${d.problem}`).join('; ') || 'нет'}. Оцени текущую версию по тем же критериям и отдельно учти: устранены ли эти дефекты, нет ли регрессий.`] : []),
    'Оцени и верни JSON.',
  ].join('\n');
}

const GENNADY_FULL: UniverseParts = { ...GENNADY_PARTS, kitDocs: KIT_DOCS };
export const DIRECTOR_INSTRUCTIONS = directorInstructions(GENNADY_FULL);
export const CRITIC_INSTRUCTIONS = criticInstructions(GENNADY_FULL);
export const EDITOR_INSTRUCTIONS = editorInstructions(GENNADY_FULL);

/** CF-09.5: предварительный режиссёрский план. Короткая инструкция; набор (kitDocs) передаётся, чтобы план опирался на реально доступные объекты. */
export const plannerInstructions = (u: UniverseParts): string => `Ты — режиссёр-постановщик ${u.brief}. Составь режиссёрский план ДО написания кода.
Для КАЖДОЙ реплики (lineId из списка) определи: action — что делает главный герой и происходит в кадре; objects — какие объекты набора нужны (персонажи, prop-типы, локация); example — конкретный наглядный пример, который РАСКРЫВАЕТ СОДЕРЖАНИЕ реплики (не абстрактная карточка: письмо, чат, таблица, до/после, предмет); composition — расположение и ракурс в вертикальном кадре с учётом безопасных зон; shot — крупность (wide|medium|close): минимум два разных вида на каждые три реплики, три одинаковых подряд нельзя; camera — static|push|pull|pan: движение камеры не менее чем в трети реплик; interaction — как главный герой ВЗАИМОДЕЙСТВУЕТ с предметом (берёт, показывает, двигает, печатает) — в большинстве реплик; focusY — вертикальная координата (0–1920) ключевого объекта/лица; subtitlePos — top|middle|bottom, где субтитры НЕ перекрывают ключевой объект (bottom занимает y≈1380–1650, top ≈230–430, middle ≈980–1180); startSec/endSec — тайминги реплики из списка.
Смысл реплики должен быть понятен без звука. Объекты — только из набора. Минимум текстовых карточек.
Ответ — строго JSON по схеме, кратко.

${u.kitDocs}`;
export const PLANNER_INSTRUCTIONS = plannerInstructions(GENNADY_FULL);

export const planCheckInstructions = (): string => `Ты — режиссёр-контролёр. Тебе даны реплики ролика, режиссёрский план и краткое описание готовых сцен (их действия и используемые ресурсы; код не показан).
Проверь ДО дорогого рендера: раскрывает ли визуальное действие каждой сцены СОДЕРЖАНИЕ соответствующих реплик (а не просто сопровождает их), совпадают ли объекты и тайминги с планом, нет ли реплик без визуального примера.
Верни JSON: score 0–100; mismatches — только реальные расхождения: lineId, sceneId, severity (critical|major|minor), problem (одна фраза), fix (что изменить в сцене). Не более 8.`;
export const PLAN_CHECK_INSTRUCTIONS = planCheckInstructions();

export function plannerInput(m: Materials): string {
  return [`Название: ${m.title}. Длительность ${m.totalSec.toFixed(2)} с.`, 'Реплики:', ...m.lines.map((l) => `- ${l.id} [${l.startSec.toFixed(2)}–${(l.startSec + l.durSec).toFixed(2)}] ${l.actor}: ${l.text}`), 'Верни план.'].join('\n');
}

export const planText = (plan: Plan): string => plan.items.map((i) => `- ${i.lineId} [${i.startSec.toFixed(2)}–${i.endSec.toFixed(2)}] действие: ${i.action}; объекты: ${i.objects.join(', ')}; пример: ${i.example}; композиция: ${i.composition}${i.shot ? `; крупность: ${i.shot}` : ''}${i.camera ? `; камера: ${i.camera}` : ''}${i.interaction ? `; взаимодействие: ${i.interaction}` : ''}${i.focusY !== undefined ? `; ключевой объект y≈${Math.round(i.focusY)}` : ''}${i.subtitlePos ? `; субтитры: ${i.subtitlePos}` : ''}`).join('\n');

export function planCheckInput(m: Materials, plan: Plan, scenes: SceneDef[]): string {
  return [
    `Ролик: ${m.title}.`, 'Реплики:', ...m.lines.map((l) => `- ${l.id} [${l.startSec.toFixed(2)}–${(l.startSec + l.durSec).toFixed(2)}] ${l.text}`),
    'Режиссёрский план:', planText(plan),
    'Готовые сцены:', ...scenes.map((s) => `### ${s.id} [${s.startSec.toFixed(2)}–${(s.startSec + s.durationSec).toFixed(2)}] ресурсы: ${s.assets.join(', ')}; действия: ${s.actions.map((a) => `${a.t.toFixed(1)}с ${a.what}`).join('; ')}`),
    'Проверь и верни JSON.',
  ].join('\n');
}
export type { PlanCheck };
