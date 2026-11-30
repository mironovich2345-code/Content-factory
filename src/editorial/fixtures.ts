import type { Storyboard } from './storyboard.js';
import type { ProblemInput } from './types.js';

/**
 * Фиктивные данные для бесплатных тестов и демо-режима пилота (без OpenAI и Tavily).
 * Помечены источником «demo» — в боте они видны как демонстрационные.
 */

const TOPICS = [
  ['Задачи растут, зарплата нет', 'Задач стало втрое больше, а зарплата прежняя', 'Задач +', 200, '%'],
  ['Повышение получил не тот', 'Отчёты готовит один, а хвалят другого', 'Отчётов: ', 12, ''],
  ['Совещание вместо письма', 'Два часа совещания без единого решения', 'Минут: ', 160, ''],
  ['Срочно в 23:47', 'Шеф пишет «срочно» поздно вечером', 'Сообщений: ', 17, ''],
  ['Новенький с ИИ', 'Новичок с ИИ делает за час работу дня', 'Скорость ×', 8, ''],
  ['Отчёт, который никто не читает', 'Еженедельный отчёт на 20 страниц уходит в пустоту', 'Страниц: ', 20, ''],
  ['Почта на 300 писем', 'Утро начинается с сотен писем', 'Писем: ', 300, ''],
] as const;

const PROBLEM_TITLES = [
  'Задачи растут, зарплата нет',
  'Повышение получил не тот',
  'Совещание вместо письма',
  'Срочно в 23:47',
  'Новенький с ИИ быстрее всех',
  'Отчёт, который никто не читает',
  'Почта на 300 писем каждое утро',
  'Начальник присваивает идеи',
  'Бесконечные согласования документа',
  'Таблица Excel на сорок вкладок',
  'Коллега сваливает свою работу',
  'Страх, что ИИ заменит отдел',
  'Планёрка ради планёрки',
  'Дедлайн вчера, ТЗ завтра',
  'Презентация за ночь до показа',
  'Чат отдела на тысячу сообщений',
  'Оценка эффективности по формуле',
  'Работа в выходные по просьбе шефа',
  'Обучение, на которое нет времени',
  'Клиент меняет требования каждый день',
  'Новая CRM, которую никто не понимает',
  'Протокол встречи на три страницы',
  'KPI, которые невозможно выполнить',
  'Опенспейс, где невозможно думать',
  'Корпоратив как обязательная задача',
];

export function fakeProblems(n = 25, week = '2026-W49'): ProblemInput[] {
  return Array.from({ length: n }, (_, i) => {
    const base = PROBLEM_TITLES[i % PROBLEM_TITLES.length]!;
    const title = i < PROBLEM_TITLES.length ? base : `${base}: продолжение ${Math.floor(i / PROBLEM_TITLES.length) + 1}`;
    return {
      title,
      description: `${title}. Демонстрационная проблема ${i + 1}: знакомая сотрудникам ситуация для сатирического ролика.`,
      audience: 'сотрудники и менеджеры среднего звена',
      sources: [{ url: `https://example.org/demo/${week}/${i + 1}`, title: `Демо-источник ${i + 1}`, date: '2026-11-30' }],
      evidence: 'демонстрационные данные (без реального исследования)',
      trigger: ['усталость от рутины', 'несправедливое руководство', 'страх потерять работу', 'желание больше зарабатывать'][i % 4]!,
      humorPotential: 3 + (i % 3),
      productLink: 'навыки применения ИИ в рабочих задачах',
      score: 90 - i,
    };
  });
}

export function fakeStoryboard(i = 0): Storyboard {
  const [title, , prefix, to, suffix] = TOPICS[i % TOPICS.length]!;
  const n = i + 1;
  return {
    title: `${title}${i >= TOPICS.length ? ` №${n}` : ''}`,
    hook: 'Геннадий видит счётчик, который растёт быстрее его терпения.',
    conflict: 'Руководитель требует больше, ничего не давая взамен.',
    plot: 'Геннадий жалуется коллеге, тот советует терпеть, но Геннадий решает посчитать свою пользу.',
    twist: 'Геннадий приносит цифры, собранные с ИИ, и руководитель сам просит научить его.',
    ending: 'Геннадий уходит с новой задачей, которую сам выбрал.',
    takeaway: 'Ценят не усталость, а результат, который видно в цифрах.',
    triggers: ['усталость от рутины', 'несправедливое руководство'],
    scenes: [
      {
        location: 'abstract',
        transition: 'cut',
        cast: ['gennady'],
        beats: [
          { speaker: 'gennady', text: 'Опять всё на мне. А ценят почему-то других.', emotion: 'tired', pose: 'shrug', camera: 'wide', reactor: null, reactorEmotion: null, caption: null, counter: { prefix, to, suffix } },
          { speaker: 'gennady', text: 'Так, стоп. Хватит это терпеть.', emotion: 'outraged', pose: 'point', camera: 'closeup_shake', reactor: null, reactorEmotion: null, caption: null, counter: null },
        ],
      },
      {
        location: 'bossOffice',
        transition: 'wipe',
        cast: ['gennady', 'boss'],
        beats: [
          { speaker: 'gennady', text: 'Я закрыл три проекта за месяц.', emotion: 'confident', pose: 'explain', camera: 'wide', reactor: 'boss', reactorEmotion: 'pleased', caption: 'Встреча с шефом', counter: null },
          { speaker: 'boss', text: 'Молодец. Но бюджета нет. Сам понимаешь.', emotion: 'sarcastic', pose: 'shrug', camera: 'closeup', reactor: 'gennady', reactorEmotion: 'annoyed', caption: null, counter: null },
        ],
      },
      {
        location: 'openOffice',
        transition: 'cut',
        cast: ['gennady', 'employee'],
        beats: [
          { speaker: 'employee', text: 'Терпи. Я пятый год так живу.', emotion: 'tired', pose: 'explain', camera: 'wide', reactor: 'gennady', reactorEmotion: 'thoughtful', caption: null, counter: null },
          { speaker: 'gennady', text: 'Терпеть — не план. Посчитаю, сколько я экономлю.', emotion: 'confident', pose: 'computer', camera: 'closeup', reactor: null, reactorEmotion: null, caption: null, counter: null },
        ],
      },
      {
        location: 'bossOffice',
        transition: 'zoom',
        cast: ['gennady', 'boss'],
        beats: [
          { speaker: 'gennady', text: 'С ИИ отдел больше не тратит часы на рутину.', emotion: 'confident', pose: 'point', camera: 'wide', reactor: 'boss', reactorEmotion: 'surprised', caption: null, counter: { prefix: '−', to: 120, suffix: ' ч' } },
          { speaker: 'boss', text: 'Хм. А этот ваш ИИ… можно и мне?', emotion: 'pleased', pose: 'explain', camera: 'closeup_shake', reactor: null, reactorEmotion: null, caption: null, counter: null },
        ],
      },
      {
        location: 'abstract',
        transition: 'fade',
        cast: ['gennady'],
        beats: [
          { speaker: 'gennady', text: 'Ценят не усталость, а цифры, которые ты принёс.', emotion: 'confident', pose: 'point', camera: 'wide', reactor: null, reactorEmotion: null, caption: 'Не терпи — считай', counter: null },
        ],
      },
    ],
    descriptions: {
      youtube: {
        title: `${title}: Геннадий нашёл выход`,
        description: `Геннадий устал работать за троих и решил не терпеть, а посчитать свою пользу. Чем закончился разговор с шефом — в ролике.`,
        takeaway: 'Вывод: показывайте результат цифрами — так его замечают.',
        hashtags: ['#офис', '#карьера', '#ИИнаработе', '#Геннадий'],
      },
      instagram: {
        title: `${title} 😅`,
        description: `Знакомо, когда задач всё больше, а признания нет? Геннадий нашёл способ, как показать свою пользу без лишних слов.`,
        takeaway: 'Сохрани: результат в цифрах работает лучше жалоб.',
        hashtags: ['#работа', '#офиснаяжизнь', '#ИИ', '#карьерныйрост'],
      },
    },
  };
}
