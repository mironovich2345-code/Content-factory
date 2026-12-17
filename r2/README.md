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
