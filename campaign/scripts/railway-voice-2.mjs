// Вторая кампания (r4–r6): озвучка трёх роликов Геннадия штатным движком Content Factory (SpeechKit LiveTTS, голос из настроек: vasily/sales).
// Запуск в оболочке сервиса на Railway:  node /tmp/gv2.mjs  (финальная фраза r4 и r6 одинакова — синтезируется один раз)
// Секреты и настройки не меняются и не печатаются. Лимит 1 ₽; каждый запрос проходит BudgetGuard и пишется в журнал расходов.
// Готовые MP3 бот присылает владельцу в Telegram (TELEGRAM_OWNER_ID).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildContext } from '/app/dist/cli/context.js';
const BLOCKS = {
 "r4": [
  "Я решил стать блогером. Купил камеру, поставил свет, снял видео за минуту. А потом три часа его монтировал. Я хотел стать блогером, а не получить второе высшее образование по видеомонтажу. Хорошо, что теперь это можно делать автоматически.",
  "Напиши Сервис, скину ссылку."
 ],
 "r5": [
  "Увидел новый тренд. Быстро снял видео и отправил монтажёру. Пока ждал, тренд успел родиться, вырасти и умереть. Спасибо, блять, очень вовремя. Теперь монтирую ролики автоматически и не жду никого. Напиши Сервис, скину ссылку."
 ],
 "r6": [
  "Решил зарабатывать на блоге. Нанял монтажёра, сценариста и дизайнера. Теперь у меня есть команда, расходы и ни одного клиента. Ребят, может, сначала хотя бы сто подписчиков наберём? Ладно, хотя бы монтаж теперь можно автоматизировать."
 ]
};
const LIMIT_RUB = 1;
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
