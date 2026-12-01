import type { Storyboard } from './storyboard.js';
import type { ProblemInput } from './types.js';

/**
 * Фиктивные данные для бесплатных тестов и демо-режима пилота (без OpenAI и Tavily).
 * Помечены источником «demo» — в боте они видны как демонстрационные.
 */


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

/** Набор разных сюжетов: каждый — своя тема, реплики, поворот и финал (для проверки различия сценариев). */
const PLOTS: Array<{
  title: string;
  hook: string;
  twist: string;
  ending: string;
  takeaway: string;
  counter: [string, number, string];
  lines: [string, string, string, string, string, string, string, string];
  loc: ['abstract' | 'bossOffice' | 'openOffice' | 'meetingRoom' | 'cabinet' | 'salesDept', 'bossOffice' | 'meetingRoom' | 'salesDept', 'openOffice' | 'cabinet'];
  other: 'boss' | 'sales' | 'client';
  peer: 'employee' | 'ai' | 'sales';
}> = [
  {
    title: 'Задачи растут, зарплата нет',
    hook: 'Счётчик задач Геннадия взлетает, а зарплата стоит на месте.',
    twist: 'Геннадий приносит шефу цифры сэкономленных часов, собранные с ИИ.',
    ending: 'Шеф просит научить его тоже.',
    takeaway: 'Ценят не усталость, а результат в цифрах.',
    counter: ['Задач +', 200, '%'],
    lines: ['Опять всё на мне. А зарплата прежняя.', 'Так, стоп. Хватит это терпеть.', 'Я закрыл три проекта за месяц.', 'Молодец. Но бюджета нет. Сам понимаешь.', 'Терпи. Я пятый год так живу.', 'Терпеть — не план. Посчитаю пользу.', 'С ИИ отдел не тратит часы на рутину.', 'Хм. А этот ваш ИИ… можно и мне?'],
    loc: ['abstract', 'bossOffice', 'openOffice'],
    other: 'boss',
    peer: 'employee',
  },
  {
    title: 'Повышение получил не тот',
    hook: 'На доске объявлений: руководителем отдела назначен Лис.',
    twist: 'На слайде Лиса внизу крупно написано: подготовил Геннадий.',
    ending: 'Шеф медленно поворачивается к Геннадию.',
    takeaway: 'Мало хорошо работать — результат должно быть видно.',
    counter: ['Отчётов: ', 12, ''],
    lines: ['Двенадцать отчётов мои. А повысили Лиса.', 'Ну конечно. Кто громче, тот и прав.', 'Шеф, вот квартальные цифры отдела.', 'Лис всегда на виду. А вы где были?', 'Я просто красиво показываю слайды.', 'Слайды мои, Лис. Я их ночами делал.', 'Внизу написано: подготовил Геннадий.', 'Так-так. Геннадий, зайдите ко мне.'],
    loc: ['openOffice', 'meetingRoom', 'cabinet'],
    other: 'sales',
    peer: 'sales',
  },
  {
    title: 'Совещание вместо письма',
    hook: 'Часы на стене показывают третий час совещания.',
    twist: 'ИИ за десять секунд выдаёт протокол: решений ноль.',
    ending: 'Шеф назначает Геннадия ответственным за короткие встречи.',
    takeaway: 'ИИ возвращает часы — тратьте их на заметную работу.',
    counter: ['Минут: ', 160, ''],
    lines: ['Сто шестьдесят минут. Решений ни одного.', 'Кажется, я засыпаю с открытыми глазами.', 'Коллеги, обсудим, как обсуждать планы.', 'Протокол к шести вечера. Подробно.', 'Протокол на три страницы? Опять ночь.', 'Минуту. Попрошу ИИ собрать итоги.', 'Итог: решений ноль, задач ноль.', 'Хм. Встречи теперь ведёте вы.'],
    loc: ['meetingRoom', 'meetingRoom', 'cabinet'],
    other: 'boss',
    peer: 'ai',
  },
  {
    title: 'Срочно в 23:47',
    hook: 'Телефон Геннадия светится ночью: шеф пишет «срочно».',
    twist: 'Геннадий настраивает ИИ, и черновик ответа готов за минуту.',
    ending: 'Шеф начинает писать ещё раньше — в 23:46.',
    takeaway: 'ИИ ускоряет работу, а цену своего времени назначаете вы.',
    counter: ['Сообщений: ', 17, ''],
    lines: ['Без тринадцати полночь. Шеф пишет снова.', 'Семнадцать сообщений. Все «срочно».', 'Почему вчерашний план не готов?', 'План готов. Я не успел оформить ответ.', 'Нейросеть может набросать черновик.', 'Давай. Пусть пишет по нашему шаблону.', 'Ответ ушёл за минуту. С цифрами.', 'Отлично. Теперь буду писать пораньше.'],
    loc: ['cabinet', 'bossOffice', 'cabinet'],
    other: 'boss',
    peer: 'ai',
  },
  {
    title: 'Новенький с ИИ',
    hook: 'Новичок за час делает работу, на которую у Геннадия уходит день.',
    twist: 'В отчёте новичка ИИ выдумал клиента, и ошибку находит Геннадий.',
    ending: 'Шеф ставит их работать в паре.',
    takeaway: 'Опыт плюс ИИ — то, что нельзя заменить.',
    counter: ['Скорость ×', 8, ''],
    lines: ['Восемь отчётов за час? Как он успевает?', 'Меня, похоже, скоро оптимизируют.', 'Учитесь у новичка. Вот это скорость!', 'Клиент возмущён. Кто писал этот отчёт?', 'Здесь клиент, которого не существует.', 'ИИ быстрый, но проверять нужно человеку.', 'Я знаю клиентов, а не только кнопки.', 'Работаете в паре. Скорость и опыт.'],
    loc: ['salesDept', 'salesDept', 'openOffice'],
    other: 'client',
    peer: 'sales',
  },
  {
    title: 'Отчёт, который никто не читает',
    hook: 'Геннадий сдаёт отчёт на двадцать страниц — в пятый раз без ответа.',
    twist: 'Геннадий сокращает отчёт до одной страницы с выводами.',
    ending: 'Шеф впервые дочитывает отчёт до конца.',
    takeaway: 'Короткий вывод ценнее длинного отчёта.',
    counter: ['Страниц: ', 20, ''],
    lines: ['Двадцать страниц. И снова тишина.', 'Интересно, их вообще кто-нибудь открывает?', 'Где выводы? Мне некогда листать.', 'Выводы на восемнадцатой странице.', 'Попробуй одну страницу вместо двадцати.', 'Пусть ИИ выделит главное за меня.', 'Одна страница. Три вывода. Цифры.', 'О, наконец-то понятно. Так и делайте.'],
    loc: ['cabinet', 'bossOffice', 'openOffice'],
    other: 'boss',
    peer: 'ai',
  },
  {
    title: 'Почта на 300 писем',
    hook: 'Утро понедельника: в почте у Геннадия триста непрочитанных.',
    twist: 'ИИ сортирует письма, и важных оказывается только пять.',
    ending: 'Геннадий уходит на обед вовремя.',
    takeaway: 'Сортировка рутины освобождает время для важного.',
    counter: ['Писем: ', 300, ''],
    lines: ['Триста писем до девяти утра.', 'Я не успею даже кофе налить.', 'Ты ответил клиенту по договору?', 'Его письмо где-то в этой лавине.', 'Попроси ИИ разобрать почту по важности.', 'Пять важных. Остальное — рассылки.', 'Клиенту ответил первым. Договор у вас.', 'Быстро. Как ты это разгрёб?'],
    loc: ['openOffice', 'salesDept', 'cabinet'],
    other: 'client',
    peer: 'ai',
  },
];

export function fakeStoryboard(i = 0): Storyboard {
  const P = PLOTS[i % PLOTS.length]!;
  const round = Math.floor(i / PLOTS.length);
  const L = P.lines;
  const [prefix, to, suffix] = P.counter;
  const beat = (speaker: Storyboard['scenes'][number]['beats'][number]['speaker'], text: string, emotion: Storyboard['scenes'][number]['beats'][number]['emotion'], pose: Storyboard['scenes'][number]['beats'][number]['pose'], camera: 'wide' | 'closeup' | 'closeup_shake', extra: Partial<Storyboard['scenes'][number]['beats'][number]> = {}) => ({
    speaker,
    text,
    emotion,
    pose,
    camera,
    reactor: null,
    reactorEmotion: null,
    caption: null,
    counter: null,
    ...extra,
  });
  return {
    title: round ? `${P.title}: вариант ${round + 1}` : P.title,
    hook: P.hook,
    conflict: `${L[3]} — и Геннадий понимает, что так продолжаться не может.`,
    plot: `${L[0]} ${L[4]} ${L[5]}`,
    twist: P.twist,
    ending: P.ending,
    takeaway: P.takeaway,
    triggers: ['усталость от рутины', 'несправедливое руководство'],
    scenes: [
      { location: P.loc[0], transition: 'cut', cast: ['gennady'], beats: [beat('gennady', L[0], 'tired', 'shrug', 'wide', { counter: { prefix, to, suffix } }), beat('gennady', L[1], 'outraged', 'point', 'closeup_shake')] },
      { location: P.loc[1], transition: 'wipe', cast: ['gennady', P.other], beats: [beat('gennady', L[2], 'confident', 'explain', 'wide', { reactor: P.other, reactorEmotion: 'pleased' }), beat(P.other, L[3], 'sarcastic', 'shrug', 'closeup', { reactor: 'gennady', reactorEmotion: 'annoyed' })] },
      { location: P.loc[2], transition: 'cut', cast: ['gennady', P.peer], beats: [beat(P.peer, L[4], 'tired', 'explain', 'wide', { reactor: 'gennady', reactorEmotion: 'thoughtful' }), beat('gennady', L[5], 'confident', 'computer', 'closeup')] },
      { location: P.loc[1], transition: 'zoom', cast: ['gennady', P.other], beats: [beat('gennady', L[6], 'confident', 'point', 'wide', { reactor: P.other, reactorEmotion: 'surprised' }), beat(P.other, L[7], 'pleased', 'explain', 'closeup_shake')] },
      { location: 'abstract', transition: 'fade', cast: ['gennady'], beats: [beat('gennady', P.takeaway, 'confident', 'point', 'wide')] },
    ],
    descriptions: {
      youtube: {
        title: `${P.title}: Геннадий нашёл выход`,
        description: `${P.hook} ${P.twist}`,
        takeaway: `Вывод: ${P.takeaway.charAt(0).toLowerCase()}${P.takeaway.slice(1)}`,
        hashtags: ['#офис', '#карьера', '#ИИнаработе', '#Геннадий'],
      },
      instagram: {
        title: `${P.title} 😅`,
        description: `Знакомо? ${P.hook} Чем всё закончилось: ${P.ending.charAt(0).toLowerCase()}${P.ending.slice(1)}`,
        takeaway: `Сохрани: ${P.takeaway.charAt(0).toLowerCase()}${P.takeaway.slice(1)}`,
        hashtags: ['#работа', '#офиснаяжизнь', '#ИИ', '#карьерныйрост'],
      },
    },
  };
}
