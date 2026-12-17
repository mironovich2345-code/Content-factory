# Изменения R1 из этапа R2-MG-01

Отдельная проверка перед интеграцией. База R1 — 697a1b9. В коммите 92c8dd5 изменены только две вспомогательные части.

| Файл | Содержание | Что проверить |
| --- | --- | --- |
| tests/r1-import.test.ts | В двух импортах importer и segment добавлено расширение .js для NodeNext. Вернулся вывод типов аргументов функций. | TypeScript проекта и три набора тестов R1 |
| r1/scripts/testdata/make-test-universe.cjs | Загрузка fs, path и Playwright через import, функция svg перенесена внутрь async, document и Image обращаются через globalThis в браузере. | Генератор по-прежнему зависит от /opt/node22/lib/node_modules/playwright и набора SVG Twemoji. В текущей среде этот путь отсутствует, генератор не запускался. |

Проверка границ изменений:

~~~bash
git diff 697a1b9 3c606b4 -- r1 tests/r1-import.test.ts
git diff 3c606b4 HEAD -- r1 tests/r1-import.test.ts
~~~

Второй diff на этапе MG-02 пуст. Реестр, схема сцены, движок персонажей и окружения не затрагивались.
