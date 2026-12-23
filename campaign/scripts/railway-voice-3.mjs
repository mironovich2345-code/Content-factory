// Третья кампания (r7–r9): озвучка трёх роликов Геннадия штатным движком Content Factory (SpeechKit LiveTTS, голос из настроек: vasily/sales).
// Запуск в оболочке сервиса на Railway:  node /tmp/gv3.mjs  (финальная фраза берётся из прошлой кампании, повторно не синтезируется)
// Секреты и настройки не меняются и не печатаются. Предохранитель 2 ₽ (согласовано до 10 ₽); каждый запрос проходит BudgetGuard и пишется в журнал расходов.
// Готовые MP3 бот присылает владельцу в Telegram (TELEGRAM_OWNER_ID).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildContext } from '/app/dist/cli/context.js';
const BLOCKS = {
 "r7": [
  "У тебя двести просмотров, а требования к монтажу как у Нетфликс. Три дня выбираешь шрифт, два часа согласовываешь переходы.",
  "Может, для начала научишься снимать то, что интересно людям? Монтаж можно автоматизировать, а освободившееся время потратить на новые идеи."
 ],
 "r8": [
  "Я понял, почему алгоритмы меня не любят. В ноябре выложил один ролик, в декабре — два. Зато каждый день проверяю статистику. Наверное, теневой бан.",
  "Или, блять, надо просто чаще выкладывать? С монтажом мне теперь помогает ИИ."
 ],
 "r9": [
  "Соболезную монтажёрам. Теперь блогеры сами смогут делать ужасные ролики. Потому что ИИ может сделать субтитры, вырезать паузы и добавить вставки.",
  "А вот научить тебя интересно говорить пока сложнее. Поэтому оставь монтаж сервису, а сам займись контентом."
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
