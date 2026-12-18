// Озвучка трёх роликов Геннадия штатным движком Content Factory (SpeechKit LiveTTS, голос из настроек: vasily/sales).
// Запуск в оболочке сервиса на Railway:  node /tmp/gv.mjs
// Секреты и настройки не меняются и не печатаются. Лимит 2 ₽; каждый запрос проходит BudgetGuard и пишется в журнал расходов.
// Готовые MP3 бот присылает владельцу в Telegram (TELEGRAM_OWNER_ID).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildContext } from '/app/dist/cli/context.js';
const BLOCKS = {
 "r1": [
  "Пока ты целый день монтируешь один ролик, я уже выспался, выпил кофе, сходил на массаж и собираюсь ужинать. Ты вообще помнишь, зачем начинал вести блог? Чтобы жить интересной жизнью или чтобы восемь часов смотреть в таймлайн?",
  "Я просто отправляю видео в сервис, а он сам делает монтаж, субтитры и вставки. Жизнь слишком короткая, чтобы двигать субтитры на три пикселя. Напиши Сервис — покажу, чем пользуюсь."
 ],
 "r2": [
  "Почему монтажёрам скоро будет нечего есть? Потому что люди не собираются платить за работу, которую уже умеет делать машина. Когда-то люди вручную стирали одежду, мыли посуду и считали на бумаге. Теперь дошла очередь и до рилсов.",
  "Загрузил видео — получил монтаж, субтитры и вставки. Сложный авторский монтаж — другое дело. Но зачем вручную делать то, что уже можно автоматизировать? Напиши Сервис — познакомлю тебя с будущим."
 ],
 "r3": [
  "Я буду руки целовать тому, кто придумал автоматически монтировать рилсы. Раньше, чтобы проверить десять идей, мне нужно было смонтировать десять роликов. Теперь мне нужно просто снять десять роликов.",
  "Пока остальные согласовывают монтаж, я уже тестирую новые гипотезы. Больше контента. Меньше расходов. Быстрее результат. И главное — мне не нужно жениться на монтажёре, чтобы позволить себе вести блог. Напиши Сервис — скину."
 ]
};
const LIMIT_RUB = 2;
const ctx = buildContext();
const e = ctx.env;
const id = (t) => createHash('sha1').update(t).digest('hex').slice(0, 10);
const jobs = Object.entries(BLOCKS).flatMap(([reel, bs]) => bs.map((text, k) => ({ reel, k, text })));
let est = 0;
for (const j of jobs) if (!ctx.speechkit.cache.get(ctx.speechkit.cacheKeyFor({ text: j.text }), 'mp3')) est += Math.ceil(j.text.length / 250) * e.YANDEX_TTS_PRICE_RUB_PER_UNIT;
console.log(`модель ${e.YANDEX_TTS_MODEL}, голос ${e.YANDEX_TTS_VOICE}/${e.YANDEX_TTS_ROLE}; запросов ${jobs.length}; оценка ${est.toFixed(2)} ₽ (лимит ${LIMIT_RUB} ₽)`);
if (est > LIMIT_RUB) { console.error('стоп: оценка выше лимита, запросы не отправлены'); process.exit(1); }
let spent = 0;
for (const j of jobs) {
  const r = await ctx.speechkit.synthesize({ text: j.text, allowPaid: true, videoId: 'gennady-reels' });
  spent += r.costRub;
  const name = `${j.reel}_b${j.k}_${id(j.text)}.mp3`;
  const fd = new FormData();
  fd.append('chat_id', String(e.TELEGRAM_OWNER_ID));
  fd.append('caption', `Геннадий ${name}`);
  fd.append('audio', new Blob([readFileSync(r.file)], { type: 'audio/mpeg' }), name);
  const res = await fetch(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendAudio`, { method: 'POST', body: fd });
  console.log(`${name}: ${r.cached ? 'из кеша' : r.costRub.toFixed(2) + ' ₽'}, Telegram ${res.ok ? 'OK' : 'ошибка ' + res.status}`);
}
console.log(`готово, потрачено ${spent.toFixed(2)} ₽`);
