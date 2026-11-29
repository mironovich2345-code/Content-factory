import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { anonymize, buildSetupReport, FIELDS, findCodeSender } from '../src/cli/commands/setupWizard.js';
import { applyHiddenInput, cleanPath, type HiddenInputState } from '../src/cli/prompt.js';
import { parseEnvText, readEnvFile, updateEnvText, writeEnvUpdates } from '../src/config/envFile.js';
import { result } from '../src/adapters/types.js';
import { FAKE, testEnv, tmpDir } from './helpers.js';

describe('.env: точечное обновление без потери настроек', () => {
  const original = '# комментарий\nOPENAI_API_KEY=old\nPAID_OPERATIONS_ALLOWED=false\n\n# ещё\nTAVILY_API_KEY=\n';

  it('меняет только переданные ключи, сохраняет комментарии и порядок', () => {
    const next = updateEnvText(original, { TAVILY_API_KEY: 'new-value' });
    expect(next).toBe(original.replace('TAVILY_API_KEY=', 'TAVILY_API_KEY=new-value'));
  });

  it('добавляет отсутствующий ключ в конец', () => {
    const next = updateEnvText(original, { TELEGRAM_OWNER_ID: '123' });
    expect(parseEnvText(next)).toMatchObject({ OPENAI_API_KEY: 'old', TELEGRAM_OWNER_ID: '123' });
  });

  it('сохраняет CRLF, если файл создан в Windows', () => {
    const next = updateEnvText(original.replace(/\n/g, '\r\n'), { OPENAI_API_KEY: 'x' });
    expect(next).toContain('OPENAI_API_KEY=x\r\n');
    expect(next.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('значения со спецсимволами экранируются и читаются обратно', () => {
    const next = updateEnvText('', { A: 'with space', B: 'has#hash', C: 'q"uote' });
    expect(parseEnvText(next)).toEqual({ A: 'with space', B: 'has#hash', C: 'q"uote' });
  });

  it('перевод строки в значении запрещён', () => {
    expect(() => updateEnvText('', { A: 'x\ny' })).toThrow();
  });

  it('запись в файл атомарна и читается', () => {
    const f = path.join(tmpDir(), '.env');
    writeFileSync(f, original);
    writeEnvUpdates(f, { OPENAI_API_KEY: FAKE.openai });
    expect(readEnvFile(f).OPENAI_API_KEY).toBe(FAKE.openai);
    expect(readFileSync(f, 'utf8')).toContain('# комментарий');
  });
});

describe('скрытый ввод', () => {
  const start: HiddenInputState = { value: '', done: false, cancelled: false };

  it('вставка целиком + Enter', () => {
    expect(applyHiddenInput(start, `${FAKE.openai}\r`)).toEqual({ value: FAKE.openai, done: true, cancelled: false });
  });

  it('Backspace, Ctrl+U, управляющие символы игнорируются', () => {
    let s = applyHiddenInput(start, 'abcd\u007f\u007f');
    expect(s.value).toBe('ab');
    s = applyHiddenInput(s, '\u0015xyz\u001b\u0016');
    expect(s.value).toBe('xyz');
  });

  it('Ctrl+C отменяет и очищает', () => {
    expect(applyHiddenInput(start, 'secret\u0003')).toEqual({ value: '', done: true, cancelled: true });
  });

  it('путь из «Копировать как путь» очищается от кавычек', () => {
    expect(cleanPath('"C:\\Users\\me\\Downloads\\client.json"')).toBe('C:\\Users\\me\\Downloads\\client.json');
  });
});

describe('определение Telegram ID по одноразовому коду', () => {
  const msg = (id: number, text: string, type = 'private', date = 2000, isBot = false) => ({
    update_id: id,
    message: { from: { id, is_bot: isBot, first_name: 'U' }, chat: { id, type }, text, date },
  });

  it('находит отправителя точного кода в личном чате', () => {
    expect(findCodeSender([msg(1, 'привет'), msg(2, 'cf-123456')], 'CF-123456', 1000)?.id).toBe(2);
  });

  it('игнорирует группы, ботов, старые сообщения и неточный код', () => {
    const ups = [msg(1, 'CF-123456', 'group'), msg(2, 'CF-123456', 'private', 2000, true), msg(3, 'CF-123456', 'private', 10), msg(4, 'код CF-123456')];
    expect(findCodeSender(ups, 'CF-123456', 1000)).toBeUndefined();
  });
});

describe('валидация вводимых значений', () => {
  const v = (key: string, value: string) => FIELDS.find((f) => f.key === key)!.validate?.(value);
  it('формат токена бота и ID каталога', () => {
    expect(v('TELEGRAM_BOT_TOKEN', FAKE.telegram)).toBeUndefined();
    expect(v('TELEGRAM_BOT_TOKEN', 'abc')).toBeDefined();
    expect(v('YANDEX_FOLDER_ID', 'b1gabcdefghij0123456')).toBeUndefined();
    expect(v('YANDEX_FOLDER_ID', 'B1G-wrong')).toBeDefined();
  });
});

describe('обезличенный отчёт', () => {
  it('не содержит секретов, ID, имён пользователей и путей профиля', () => {
    const env = testEnv({
      OPENAI_API_KEY: FAKE.openai,
      TELEGRAM_BOT_TOKEN: FAKE.telegram,
      INSTAGRAM_ACCESS_TOKEN: FAKE.meta,
      TELEGRAM_OWNER_ID: '987654321',
    });
    const checks = [
      result('Telegram Bot API', 'OK', 'real', 'getMe выполнен успешно @gena_secret_bot id 987654321'),
      result('YouTube', 'OK', 'real', 'канал UCg2ZExnaILzh-tX7nOXObKw подтверждён'),
      result('Yandex SpeechKit', 'PAID_TEST_REQUIRED', 'offline', 'требуется платный тест'),
      result('X', 'FAIL', 'real', `ошибка с ключом ${FAKE.openai} в C:\\Users\\Ivan\\Downloads и /home/ivan/x`),
    ];
    const doctor = [result('Node.js', 'OK', 'offline', 'v22')];
    const report = buildSetupReport({ at: new Date(), env, doctor, checks });
    for (const leak of [FAKE.openai, FAKE.telegram, FAKE.meta, '987654321', 'gena_secret_bot', 'UCg2ZExnaILzh-tX7nOXObKw', 'Ivan', 'ivan']) {
      expect(report).not.toContain(leak);
    }
    expect(report).toContain('требуется платный тест');
    expect(report).toContain('| OPENAI_API_KEY | задан |');
    expect(anonymize('id 1234567')).toBe('id ***67');
  });
});

describe('обезличивание путей и версий', () => {
  it('путь к проекту заменяется, версии пакетов не портятся', async () => {
    const { PROJECT_ROOT } = await import('../src/config/env.js');
    expect(anonymize(`нет файла ${PROJECT_ROOT}/secrets/x.json`)).toBe('нет файла <папка проекта>/secrets/x.json');
    expect(anonymize('remotion@4.0.547')).toBe('remotion@4.0.547');
    expect(anonymize('бот @gena_bot')).toBe('бот @***');
  });

  it('строки окружения не называются «подключено»', () => {
    const report = buildSetupReport({ at: new Date(), env: testEnv(), doctor: [result('Бюджет', 'OK', 'offline', 'x')], checks: [] });
    expect(report).toContain('| Бюджет | в порядке |');
  });
});
