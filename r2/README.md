# R2-MG-01 · Декларативный слой интерфейса

[Демо «Сигнал»](artifacts/signal.mp4) · [Ключевые кадры](artifacts/contact.png) · [JSON Schema](layer.schema.json)

## Запуск

Из корня репозитория с Node 24, Chromium, FFmpeg и системными шрифтами Noto Sans и DejaVu Sans Mono. Используются зависимости из корневого lock-файла. Переменная R1_BROWSER задаёт путь к исполняемому файлу Chromium. На Linux по умолчанию используется /usr/bin/chromium.

~~~bash
npm ci --include=dev --cache /workspace/.npm-cache
export PATH="$PWD/node_modules/.bin:$PATH"
tsx r2/mg/render.ts r2/examples/signal.json out/signal.mp4
bash r2/contact.sh out/signal.mp4 out/contact.png
tsx r2/mg/render.ts r2/examples/drag.json out/drag.mp4
# Только отдельные PNG, в произвольном порядке
tsx r2/mg/render.ts r2/examples/signal.json out/still 370 49 206
# Проверка повторяемости в том же окружении
tsx r2/mg/render.ts r2/examples/signal.json out/second.mp4
cmp out/signal.mp4 out/second.mp4
ffprobe -v error -show_streams out/signal.mp4
npm run typecheck
tsc -p r1
tsc -p r2
npm run lint
vitest run tests/r1-*.test.ts tests/r2-mg.test.ts
~~~

Для машины вне Cloud выберите доступный каталог кэша npm. Команда contact.sh рассчитана на длительность и раскадровку «Сигнала».

## Встраивание

Вход — параметры экранного слоя. Для совмещения с персонажами импортируйте MotionLayer из mg/Layer.tsx и parseLayer из mg/model.ts. Разберите JSON один раз до рендера. Внутри своего контейнера 1080×1920 разместите поверх видео следующий элемент без указания background в данных.

~~~tsx
<MotionLayer layer={validatedLayer} time={frame / fps - startSeconds} />
~~~

Координаты совпадают с экранной графикой cf-scene/1 и не зависят от камеры. Время локальное для слоя. Родитель задаёт его интервал через Remotion Sequence. Самостоятельный вход mg/index.tsx регистрирует только локальную композицию MotionUI. Общие GraphicSchema, SceneSchema, Root и рендер R1 не изменяются. Прямая запись в graphics[] потребует согласованного расширения перечисления и диспетчера R1. Подмена существующих типов не используется.

## Справочник

[Основной пример](examples/signal.json) показывает последовательность действий. [Второй пример](examples/drag.json) показывает перенос и ошибку. Минимальный слой:

~~~json
{"duration":3,"items":[{"kind":"button","id":"go","x":240,"y":850,"w":600,"h":150,"fill":"#ceff52","text":"Запустить"}]}
~~~

- duration задаёт секунды. items рисуются по порядку. background необязателен. accent, ink, success, error и fill/color используют #RRGGBB. size, radius и font настраиваются для слоя и отдельных элементов. Список разрешённых шрифтов указан в схеме.
- У каждого элемента уникальный id. x, y задают левый верхний угол в пикселях, w, h — размеры. t и end задают начало и конец показа. enter и exit задают длину плавного появления и ухода. Время всех событий, включая дочерние, отсчитывается от начала слоя. Синхронизируйте события одинаковыми значениями t. Для смены состояния замените элемент в том же месте через end и t.
- browser содержит tabs, active (индекс с нуля), address, navigation (список t, active, address), scroll (переходы к абсолютному смещению to), children. Начало координат детей под панелью высотой 168 px. Доступны все простые компоненты. Панели не вкладываются. Навигация меняет оформление адреса и вкладки, содержимое задаётся отдельно временем показа детей.
- label, input, button, notice и card принимают text, detail, typing, state. Варианты state — idle, loading, success, error. Карточка включает волновую миниатюру и кнопку воспроизведения. wave рисует детерминированный сигнал по seed. progress показывает полосу по одноимённому переходу. Длинный текст ограничен рамкой с многоточием. Размеры подбирайте под текст и шрифт.
- terminal принимает title, gap и упорядоченные lines. Для строки задайте t, text, typing (число секунд), state и при необходимости progress. Предусмотрите место для полосы внутри gap. Команды отображаются буквально.
- Переход состоит из t, dur и ease (smooth, linear или out). Такой объект используется в typing простых компонентов, progress, scroll и cursor.events. Длительность положительная. Шаги прокрутки и движения курсора не должны пересекаться внутри одного трека.
- cursor задаёт начальные x, y, размер size, необязательный end и события. target ссылается на id. u и v — доли ширины и высоты, по умолчанию центр. action принимает hover, click или drag. Клик происходит при t + dur. Движок сам учитывает смещения браузера и прокрутку. Перед drag наведите курсор в центр from, затем укажите target места назначения. Переносите элементы внутри одного контейнера. Перенос не меняет родителя DOM и не снимает обрезку браузера.
- Все состояния рассчитываются от времени кадра. Ввод JSON проходит строгую схему Zod и проверки ссылок и геометрии до сборки. Генерация структурной схемы выполняется через node_modules/.bin/tsx r2/mg/schema.ts > r2/layer.schema.json. Межэлементные ограничения проверяет parseLayer. Интерфейс не запускает команды, не исполняет HTML и не загружает адреса из JSON.

## R2-MG-02 · Библиотека графики

[Результаты и артефакты](../docs/R2-MG-02-REPORT.md) · [Предложение для cf-scene/1](../docs/R2-MG-02-INTEGRATION.md) · [Аудит R1](../docs/R2-MG-01-R1-CHANGES.md)

### Выбор темы и размещение

В том же файле слоя можно смешивать старые элементы с kind=graphic. Тема editorial задаёт бумажный фон и Liberation Serif, technology — тёмный фон и Noto Sans, education — кремовый фон и DejaVu Sans. Цвета ink, accent, background, шрифт font и радиус radius можно переопределить. transparent=true убирает фон при наложении. MP4 H.264 не сохраняет альфа-канал. Для последующего композитинга используйте компонент в React либо PNG.

~~~json
{
  "theme":"editorial","duration":5,"safe":{"x":72,"top":110,"bottom":180},
  "items":[
    {"id":"heading","kind":"graphic","x":80,"y":240,"w":920,"h":340,
     "t":0,"end":4.8,"entrance":"zoom","departure":"fade","enter":0.4,"exit":0.35,
     "size":108,"animate":1.2,"easing":"out","z":2,
     "visual":{"type":"heading","text":"От идеи до запуска","highlight":[1,3]}}
  ]
}
~~~

safe проверяет итоговые прямоугольники верхнего уровня в логических пикселях. Слева и справа откладывается x. Движение во время slide и drag проверяйте отдельно. Размер полотна в стандартном CLI 1080×1920. SVG подстраивается под w и h. Для адаптации всего холста к другому разрешению сохраните его пропорции. Порядок по возрастанию z, при равенстве решает порядок в массиве. Внутри окна браузера действует исходный список простых компонентов.

t, end, enter, exit измеряются в секундах. Появление и уход задаются независимо через entrance и departure (fade, zoom, slide). animate задаёт время внутренней анимации с момента t. easing принимает smooth, out или linear. Начинайте соседние элементы в одном t для синхронизации. Внутри graphic доступны цвет color, заливка fill, accent, font, верхняя граница размера текста size и строковое weight (400 или 700). Для SVG, где шрифт становится слишком мелким, увеличьте бокс или сократите строку.

### Содержимое visual

| type | Поля и поведение |
| --- | --- |
| heading | text, highlight (индексы слов от нуля), align — left, center, right. Слова появляются последовательно. Используйте переносы строк для ручной разбивки. Длинные заголовки в высоких блоках переносятся автоматически. |
| counter | from, to, decimals (0–3), unit и align. Поддерживаются отрицательные значения и десятичная запятая. |
| chart | mode — bar, line или comparison. points содержит от 2 до 8 объектов label, value и необязательный color. Для comparison нужны ровно две точки. Общая шкала от нуля до максимума, без отрицательных значений. unit добавляется к подписям. |
| sequence | mode — горизонтальный timeline, вертикальный process или checklist. В steps от 1 до 8 объектов title и необязательный detail. Для process можно задать icon вместо номера. |
| compare | before и after содержат title и необязательный detail. labels переименовывает обе колонки. |
| info | title, необязательные detail и icon. Появление карточки настраивается полями элемента. |
| connection | direction — left, right, up, down. arrow и dashed управляют наконечником и пунктиром. Позицию и длину определяет рамка. |
| icon | name — cup, ticket, check, sun, moon, clock или spark. Для moon доля видимого освещённого диска задаётся через fromPhase и phase от 0 до 1. |
| image | src — встроенный data URI PNG, JPEG или WebP в base64 длиной до 1 000 000 символов. alt обязателен. fit — contain или cover. zoom от 1 до 2. Декодирование выполняет Chromium. |

Повторно используйте kind=progress из MG-01 для шкалы времени. Примеры [кофейни](examples/cafe.json), [сравнения](examples/latency.json), [фаз Луны](examples/luna.json) и [прозрачного слоя](examples/overlay.json) независимо меняются без правок TSX.

### Проверка и воспроизведение

~~~bash
set -e
export PATH="$PWD/node_modules/.bin:$PATH"
export MG_CHECK_TEXT=1
for film in cafe latency luna; do
  tsx r2/mg/render.ts "r2/examples/$film.json" "out/$film.mp4"
  bash r2/sheet.sh "out/$film.mp4" "out/$film.png"
  ffprobe -v error -count_frames -show_entries stream=codec_name,width,height,r_frame_rate,nb_read_frames,duration "out/$film.mp4"
done
tsx r2/mg/render.ts r2/examples/overlay.json out/overlay 100 15
vitest run tests/r1-*.test.ts tests/r2-*.test.ts
tsc -p r1
tsc -p r2
npm run typecheck
npm run lint
npm run secrets:scan
~~~

MG_CHECK_TEXT=1 включает проверку SVG через getBBox в Chromium с допуском 2 px и минимальным кеглем 30 px. Эта проверка не оценивает художественную читаемость и контраст. Для корректного воспроизведения нужны те же системные шрифты. В Node без DOM функция подбора использует приближение. Проверка в Chromium остаётся обязательной для визуальной приёмки.
