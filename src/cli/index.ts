#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { getEnv, resolveProjectPath } from '../config/env.js';
import { redact } from '../core/redact.js';
import { scenarioVoiceLines, validateScenario } from '../schema/scenario.js';
import { estimateSpeechkitRequestsRub } from '../adapters/pricing.js';
import { splitForSynthesis } from '../adapters/speechkit/splitText.js';
import { runYouTubeAuth } from '../adapters/youtube/authFlow.js';
import { INTEGRATIONS, type IntegrationName, runCheck } from './commands/check.js';
import { runCosts } from './commands/costs.js';
import { runDoctor } from './commands/doctor.js';
import { describeBuiltRequest } from '../adapters/speechkit/speechkit.js';
import { PythonSdkTransport } from '../adapters/speechkit/pythonTransport.js';
import { voiceConfigProblem } from '../adapters/speechkit/voices.js';
import { runSetupWizard } from './commands/setupWizard.js';
import { runSpeechkitPaidTest } from './commands/speechkitPaidTest.js';
import { createAuthLink, redirectUri } from '../server/youtubeWebAuth.js';
import { runTelegramWhoami } from './commands/telegramWhoami.js';
import { buildContext } from './context.js';
import { exitCodeFor, printResults } from './output.js';

const program = new Command();
program.name('cf').description('AI CONTENT FACTORY — CLI этапа CF-01').showHelpAfterError();

program
  .command('setup')
  .description('мастер локальной настройки: ключи, OAuth JSON, YouTube, Telegram ID, бесплатные проверки, отчёт')
  .action(async () => {
    process.exitCode = await runSetupWizard();
  });

program
  .command('doctor')
  .description('проверка готовности окружения без сети и без расходов')
  .action(async () => {
    const results = await runDoctor(getEnv());
    printResults('CF-01 doctor (без сетевых запросов)', results);
    process.exitCode = exitCodeFor(results);
  });

program
  .command('check')
  .description(`проверки интеграций (только бесплатные запросы): ${INTEGRATIONS.join(', ')} или all`)
  .argument('[integrations...]', 'список проверок', ['all'])
  .option('--json', 'вывод в JSON (для серверного журнала и автоматизации)')
  .option('--paid-test', 'устарело: используйте speechkit:paid-test')
  .action(async (names: string[], opts: { json?: boolean; paidTest?: boolean }) => {
    if (opts.paidTest) {
      console.error('Платный тест вынесен в отдельную команду: npm run cf -- speechkit:paid-test --confirm');
      process.exitCode = 2;
      return;
    }
    const list = names.includes('all') ? [...INTEGRATIONS] : names;
    const bad = list.filter((n) => !INTEGRATIONS.includes(n as IntegrationName));
    if (bad.length) {
      console.error(`Неизвестные проверки: ${bad.join(', ')}`);
      process.exitCode = 2;
      return;
    }
    const results = await runCheck(buildContext(), list as IntegrationName[]);
    if (opts.json) console.log(redact(JSON.stringify({ at: new Date().toISOString(), results }, null, 2)));
    else printResults('Проверки интеграций (только бесплатные запросы)', results);
    process.exitCode = exitCodeFor(results);
  });

program
  .command('speechkit:paid-test')
  .description('ПЛАТНЫЙ тест SpeechKit: один запрос ≤ 250 символов = 0,25 ₽ (нужны PAID_OPERATIONS_ALLOWED=true и --confirm)')
  .option('--confirm', 'подтверждаю платный запрос')
  .action(async (opts: { confirm?: boolean }) => {
    const r = await runSpeechkitPaidTest(buildContext(), { confirm: Boolean(opts.confirm) });
    printResults('Платный тест SpeechKit', [r]);
    process.exitCode = r.status === 'OK' ? 0 : 1;
  });

program
  .command('speechkit:dry-run')
  .description('БЕСПЛАТНО: собрать запрос SpeechKit средствами SDK без отправки и показать model/voice/role/формат')
  .action(async () => {
    const ctx = buildContext();
    const e = ctx.env;
    const problem = voiceConfigProblem({ model: e.YANDEX_TTS_MODEL, voice: e.YANDEX_TTS_VOICE, role: e.YANDEX_TTS_ROLE, speed: e.YANDEX_TTS_SPEED });
    if (problem) {
      console.error(`Несовместимые параметры: ${problem}`);
      process.exitCode = 1;
      return;
    }
    const t = new PythonSdkTransport({ pythonBin: e.PYTHON_BIN });
    const r = await t.buildRequest({ text: 'Геннадий на связи. Проверка озвучки.', model: e.YANDEX_TTS_MODEL, voice: e.YANDEX_TTS_VOICE, role: e.YANDEX_TTS_ROLE, speed: e.YANDEX_TTS_SPEED });
    console.log(`Запрос собран SDK и НЕ отправлен: ${describeBuiltRequest(r)}`);
  });

program
  .command('youtube:redirect-uri')
  .description('показать точный Redirect URI для OAuth-клиента Web application')
  .action(() => {
    console.log(redirectUri(getEnv()));
  });

program
  .command('youtube:web-link')
  .description('серверная авторизация YouTube: одноразовая ссылка для владельца (действует 10 минут)')
  .action(() => {
    const link = createAuthLink(getEnv());
    console.log('Откройте ссылку в браузере, войдите тестовым пользователем и выберите канал «Gena».');
    console.log(`Ссылка действует до ${link.expiresAt} и может быть использована один раз:\n\n${link.url}\n`);
    console.log(`Redirect URI (должен быть в OAuth-клиенте): ${link.redirectUri}`);
  });

program
  .command('youtube:auth')
  .description('локальная OAuth-авторизация YouTube через браузер (loopback)')
  .option('--no-browser', 'не открывать браузер автоматически')
  .action(async (opts: { browser: boolean }) => {
    const env = getEnv();
    const r = await runYouTubeAuth(env, { openBrowser: opts.browser });
    console.log(`\nГотово. Канал подтверждён: ${r.channelTitle ?? '?'} (${r.channelId}).`);
    console.log(`Refresh token сохранён: ${r.tokenFile}`);
    if (env.YOUTUBE_OAUTH_TESTING_MODE) {
      console.log('Режим Testing: refresh token действует 7 дней. За сутки до истечения doctor/check предупредят; после — попросят повторить npm run youtube:auth.');
    }
  });

program
  .command('telegram:whoami')
  .description('безопасно показать Telegram ID отправителей последних сообщений боту (ничего не отправляет)')
  .action(async () => {
    process.exitCode = await runTelegramWhoami(buildContext());
  });

program
  .command('costs')
  .description('сводка журнала операций и расходов')
  .action(() => runCosts(buildContext()));

program
  .command('costs:resolve')
  .description('сверка неопределённого резерва с биллингом провайдера')
  .argument('<reservationId>', 'ID резерва из npm run costs')
  .requiredOption('--actual <rub>', 'фактическая сумма из биллинга, ₽')
  .action((id: string, opts: { actual: string }) => {
    const ctx = buildContext();
    const r = ctx.guard.resolve(id, Number(opts.actual.replace(',', '.')));
    console.log(`Резерв ${r.id} сверен: ${r.actualRub?.toFixed(4)} ₽.`);
  });

program
  .command('budget:unlock')
  .description('снять аварийный стоп платных операций (после разбора причины)')
  .option('--confirm', 'подтверждаю, что причина превышения разобрана')
  .action((opts: { confirm?: boolean }) => {
    const ctx = buildContext();
    const b = ctx.ledger.breakerState();
    if (!b.tripped) {
      console.log('Аварийный стоп не активен.');
      return;
    }
    console.log(`Аварийный стоп с ${b.at}: ${b.reason}`);
    if (!opts.confirm) {
      console.log('Для снятия повторите с флагом --confirm.');
      process.exitCode = 1;
      return;
    }
    ctx.guard.reset();
    console.log('Аварийный стоп снят. Платные операции по-прежнему требуют PAID_OPERATIONS_ALLOWED=true и --allow-paid.');
  });

program
  .command('scenario:validate')
  .description('проверить JSON сценария по схеме и оценить стоимость озвучки')
  .argument('<file>', 'путь к JSON сценария')
  .action((file: string) => {
    const env = getEnv();
    const data = JSON.parse(readFileSync(resolveProjectPath(file), 'utf8'));
    const r = validateScenario(data);
    if (!r.ok) {
      console.error('Сценарий НЕ прошёл проверку:');
      for (const e of r.errors) console.error(`  - ${e}`);
      process.exitCode = 1;
      return;
    }
    const lines = scenarioVoiceLines(r.scenario);
    const chars = lines.reduce((a, l) => a + [...l].length, 0);
    // Каждая реплика — отдельный запрос (длинная делится на фрагменты); каждый запрос тарифицируется отдельно.
    const requests = lines.flatMap((l) => splitForSynthesis(l, Math.floor(env.YANDEX_TTS_MAX_CHARS_PER_REQUEST)));
    const rub = estimateSpeechkitRequestsRub(env, requests);
    console.log(`Сценарий «${r.scenario.title}» корректен. Сцен: ${r.scenario.scenes.length}, реплик: ${lines.length}, символов: ${chars}.`);
    console.log(`Оценка озвучки: ${requests.length} запр. × блоки по ${env.YANDEX_TTS_UNIT_CHARS} симв. = ${rub.toFixed(2)} ₽ (цель ≤ ${env.TARGET_COST_PER_VIDEO_RUB} ₽ на ролик)`);
  });

program.parseAsync(process.argv).catch((e: unknown) => {
  console.error(redact(`Ошибка: ${(e as Error)?.message ?? String(e)}`));
  process.exitCode = 1;
});
