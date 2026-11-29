import { getEnv, SECRET_KEYS } from '../config/env.js';
import { CURRENT_STAGE } from '../core/publishing.js';
import { redact, registerSecret } from '../core/redact.js';
import { createApp, gracefulShutdown, MIN_ADMIN_TOKEN_LENGTH } from './app.js';
import { publicBaseUrl } from './youtubeWebAuth.js';

/**
 * Точка входа сервиса на Railway.
 * При старте НЕ выполняются ни платные операции, ни проверки интеграций, ни отправка сообщений.
 */

const env = getEnv();
for (const k of SECRET_KEYS) registerSecret(env[k]);
const log = (l: string) => console.log(redact(`[content-factory] ${l}`));

log(`старт: этап ${CURRENT_STAGE}, порт ${env.PORT}, Railway: ${env.IS_RAILWAY ? 'да' : 'нет'}`);
log(`данные: ${env.CF_DATA_DIR} (постоянный том: ${env.DATA_ON_VOLUME ? 'да' : 'НЕТ'})`);
if (env.IS_RAILWAY && !env.DATA_ON_VOLUME) log('ВНИМАНИЕ: Volume не подключён — журнал бюджета не сохранится, платные операции заблокированы');
log(`публикация: запрещена (этап ${CURRENT_STAGE}); платные операции: ${env.PAID_OPERATIONS_ALLOWED ? 'разрешены только по --confirm/--allow-paid' : 'запрещены'}`);
log(`админ-эндпоинты: ${env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= MIN_ADMIN_TOKEN_LENGTH ? 'включены' : 'выключены (нет ADMIN_TOKEN)'}`);
log(`публичный адрес: ${publicBaseUrl(env) ?? 'не определён'}`);

const server = createApp(env, { log });
server.listen(env.PORT, env.HOST, () => log(`HTTP слушает ${env.HOST}:${env.PORT}`));

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (stopping) {
      log(`${sig} повторно — немедленный выход`);
      process.exit(1);
    }
    stopping = true;
    log(`${sig}: корректная остановка…`);
    void gracefulShutdown(server, { log }).then(() => {
      log('остановлен');
      process.exit(0);
    });
  });
}
