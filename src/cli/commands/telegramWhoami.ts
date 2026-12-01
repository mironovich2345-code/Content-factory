import { isOwner } from '../../adapters/telegram.js';
import type { Context } from '../context.js';

/**
 * Безопасное определение Telegram ID владельца.
 *  - бот ничего не отправляет;
 *  - обновления читаются без подтверждения (offset не передаётся);
 *  - ID не записывается автоматически: владелец сам сверяет имя и вписывает ID в .env.
 */
export async function runTelegramWhoami(ctx: Context): Promise<number> {
  const me = await ctx.telegram.getMe();
  console.log(`Бот: @${me.username} (id ${me.id})`);
  const wh = await ctx.telegram.getWebhookInfo();
  if (wh.url) {
    console.log('У бота установлен webhook — getUpdates недоступен. Webhook не изменяю (это требует решения владельца).');
    return 1;
  }
  const updates = await ctx.telegram.getRecentUpdates();
  const senders = new Map<number, { name: string; username?: string; text?: string; date: number; chatType: string }>();
  for (const u of updates) {
    const m = u.message;
    if (!m?.from || m.from.is_bot) continue;
    senders.set(m.from.id, {
      name: m.from.first_name,
      username: m.from.username,
      text: m.text?.slice(0, 40),
      date: m.date,
      chatType: m.chat.type,
    });
  }
  if (!senders.size) {
    console.log(`\nНет входящих сообщений. Откройте https://t.me/${me.username}, отправьте боту /start и повторите команду.`);
    return 0;
  }
  console.log('\nОтправители последних сообщений (сверьте имя и время со своим сообщением):');
  for (const [id, s] of senders) {
    const when = new Date(s.date * 1000).toLocaleString('ru-RU');
    const mark = isOwner(ctx.env, id) ? '  ← уже в allowlist' : '';
    console.log(`  ID ${id}  ${s.name}${s.username ? ` (@${s.username})` : ''}  [${s.chatType}]  ${when}  «${s.text ?? ''}»${mark}`);
  }
  console.log('\nЕсли это вы — впишите ID в .env: TELEGRAM_OWNER_ID=<ваш ID>. Чужие ID не добавляйте.');
  if (Array.from(senders.values()).some((s) => s.chatType !== 'private')) {
    console.log('ВНИМАНИЕ: есть сообщения не из личного чата. Используйте только ID из личного чата с ботом.');
  }
  return 0;
}
