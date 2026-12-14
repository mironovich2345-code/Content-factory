# R1-P1 — спецификация внешних ассетов и промпты генерации

Ассеты генерирует владелец во внешнем инструменте (любой генератор изображений). Конвейер импорта от генератора не зависит: он принимает PNG/WebP и сам режет, ригует и раскладывает их в `cf-character/1`, окружение и предметы.

## 0. Главные правила (от них зависит автоматическая нарезка)

1. **Один объект — одна картинка.** Исключение — листы голов-эмоций и ртов (раздел 3): там мелкие элементы с большими промежутками, и они режутся надёжно.
2. **Фон:** прозрачный PNG (лучше всего). Если прозрачность недоступна — ровный однотонный **#FFFFFF** без градиента, текстуры, теней на полу, виньетки и рамки.
3. **Объект целиком в кадре:** уши, хвост, ступни и пальцы не обрезаны; поле 5–8 % по краям; ничего не касается краёв.
4. **Замкнутый контур:** тёмная обводка (#3B2417 или близкая) одинаковой толщины, около 0,5 % ширины картинки (5 px при 1024), без разрывов. По контуру отделяется фон.
5. **Плоская заливка:** основной цвет и одна тень (cel shading). Без шума, текстуры, бликов-градиентов и размытия.
6. **Размер:** портрет 1024×1536 и больше (идеально 2048×3072). Персонаж занимает 85–90 % высоты.
7. **Без текста, логотипов, подписей, водяных знаков, рамок, сеток и подложек.**
8. **Согласованность:** каждую следующую картинку персонажа генерировать **с утверждённой базовой картинкой в качестве референса** (image-to-image / reference / edit), с той же формулировкой стиля.

## 1. Что генерировать отдельно, а что листом

| № | Ассет | Отдельно или листом | Зачем |
|---|---|---|---|
| C1 | Базовая поза: анфас, A-поза | **отдельно**, обязательно | источник рига: слои, суставы, лицо |
| C2 | Лист-разворот: анфас, 3/4, профиль, спина | лист из 4 фигур, широкие промежутки | только эталон согласованности, не режется в риг |
| C3 | Головы-эмоции (9 шт.) | **лист 3×3**, промежутки ≥ 12 % | замена головы по эмоции + моргание |
| C4 | Рты-виземы (9 шт.) | **лист 3×3**, промежутки ≥ 15 % | синхронизация губ |
| C5 | Позы всего тела (8 шт.) | **каждая отдельно** | библиотека поз: указывает, машет, думает и т. д. |
| E1 | Пустая комната (задник) | отдельно, непрозрачный | дальний слой окружения |
| E2 | Мебель: стол, диван, полка, растение | **каждая отдельно**, прозрачный | средний и передний планы, глубина |
| O1 | Предметы и их состояния | **каждый предмет и каждое состояние отдельно**, прозрачный | взаимодействия и смена состояний |

Позы (C5) нельзя объединять в лист: при генерации на одном листе фигуры получают разный масштаб и стиль, конечности пересекаются, и нарезка ломается.

## 2. Общий блок стиля (вставлять в начало каждого промпта)

```
STYLE: professional modern 2D cartoon illustration for an animated explainer series, clean vector look,
bold uniform dark-brown outline (#3B2417) of consistent width on every shape, closed outlines with no gaps,
flat colors with exactly one soft cel-shade tone, no gradients, no texture, no noise, no glow,
warm harmonious palette, appealing chunky proportions, large expressive eyes with a single white highlight,
clear readable silhouette, moderate detail. Not 3D, not voxel, not emoji, not clip-art, not photorealistic.
Original design, does not resemble any existing franchise character.
```

Общее для персонажа (добавлять после описания):

```
TECHNICAL: single character only, full body fully inside the frame with ~6% empty margin on all sides,
nothing touches the image edges, transparent background (if transparency is unavailable: perfectly flat
pure white #FFFFFF background), no floor, no ground shadow, no cast shadow, no props, no text, no frame.
```

## 3. Персонажи

### Пропорции (одинаковы для всех трёх — один скелет `biped/1`)

Рост ≈ 3,2 головы: голова (без ушей) — 31 % роста, торс — 30 %, ноги — 39 %. Руки достают до середины бедра. Ширина плеч — 1,3 ширины головы. Кисти крупные, мультяшные: четыре пальца, большой палец отдельно.

### Описания персонажей (подставляются как CHARACTER)

**A. Красная панда — ведущая («Ми́ра»)**
```
CHARACTER: an anthropomorphic red panda presenter, young adult, curious upbeat quick-witted teacher.
Fur: russet orange-red body fur (#C8552B), cream-white face markings and inner ears (#F6E7D2),
dark brown-black legs and forearms fur (#3B2A24), tear-mark stripes under the eyes, small dark nose,
big round amber eyes (#E39B2E iris). Ringed bushy tail with alternating russet and cream bands.
Clothing: oversized mustard-yellow hoodie (#F2B53A) with fitted cuffs at the wrists and a small round
teal enamel pin (#2F7F7A) on the chest, dark teal joggers (#24545A) with fitted ankle cuffs,
white sneakers with orange laces. Over-ear headphones (#2B2F3A with teal ear cups) resting around the neck.
```

**B. Енот-изобретатель («Бо́лт»)**
```
CHARACTER: an anthropomorphic raccoon inventor, clever, slightly chaotic tinkerer who builds things to
explain ideas. Fur: warm grey (#8C8C93) with lighter muzzle and belly (#D9D6D0), black eye mask band
(#26262B), dark grey hands, striped tail with dark rings. Big round eyes with light-blue iris (#7CC4E8).
Clothing: brass workshop goggles (#C9963B frames, teal lenses) pushed up on the forehead, a rolled-up
denim work shirt (#4C6F9E) with sleeves rolled to the elbows, a rust-orange canvas apron (#D0683A)
with two front tool pockets (a screwdriver and a pencil visible in pockets), dark brown trousers (#4A3428),
sturdy brown boots.
```

**C. Выдра-рассказчица («Ло́ра»)**
```
CHARACTER: an anthropomorphic otter storyteller, calm, warm and witty narrator. Fur: glossy chocolate
brown (#6B4329) with light cream muzzle, cheeks and throat (#EBD9BF), small round ears, a few whisker dots,
big dark eyes with warm brown iris (#5A341E). Clothing: cosy cream knitted turtleneck sweater (#F1E6CF)
with simple rib knit lines, a burgundy corduroy jacket (#8E2F3A) worn open, dark green trousers (#2F5240),
brown ankle boots. A small brass round brooch on the jacket lapel. NO bag straps crossing the body.
```

(Сумка-планшет у выдры убрана: ремень через корпус пересекает руку и ломает нарезку. Сумку можно сделать отдельным предметом.)

### C1. Базовая поза (обязательно, одна картинка) — 1024×1536+

```
{STYLE}
{CHARACTER}
POSE: neutral front-facing A-pose, character looks straight at the viewer, body perfectly symmetric
and facing the camera, standing upright with weight on both feet.
Arms held straight and angled 30 degrees away from the torso, so there is a clearly visible empty gap of
background between each inner arm and the torso all the way from the armpit to the wrist.
Hands open, palms facing the viewer, fingers together, thumbs slightly apart, hands not touching anything.
Legs straight and slightly apart with a clearly visible empty gap between the legs from the crotch to the feet;
feet flat, toes pointing slightly outward.
The tail extends down and out to the character's left side (viewer's right), fully visible, NOT overlapping
the legs, arms or body.
Face: neutral pleasant expression, eyes fully open looking at the viewer, mouth CLOSED in a small soft smile,
no teeth visible, eyebrows relaxed.
Clothing sleeves and hems are fitted and do not hang into the gaps between arms, torso and legs.
{TECHNICAL}
```

Проверки при приёмке C1 (импорт делает их автоматически):
- просвет между рукой и корпусом есть не менее чем на 8 % высоты;
- ноги разделены ниже паха;
- лицо анфас, глаза и рот различимы;
- хвост не касается ног.

### C2. Лист-разворот (эталон, не режется) — 2048×1024+

```
{STYLE}
{CHARACTER}
Character turnaround reference sheet of the SAME character as the reference image: four full-body views
in one row, left to right: front view, three-quarter view (turned 45 degrees to the viewer's left),
side profile facing left, back view. All four views exactly the same height, standing on the same invisible
baseline, relaxed A-pose, neutral expression, identical outfit, colors and proportions in every view.
Wide empty spacing between the views (at least 10% of the image width). No labels, no text.
{TECHNICAL — "single character only" заменить на "four views of one character"}
```

### C3. Лист голов-эмоций — 2048×2048, сетка 3×3

```
{STYLE}
Expression sheet of the SAME character as the reference image: nine head-and-neck portraits arranged in
a 3x3 grid, every head exactly the same size and scale, facing the viewer straight on (front view), head
cut at the base of the neck with a straight horizontal line, ears fully visible, identical design and colors.
Wide empty spacing between the heads (at least 12% of the image width), heads never touch each other.
Order, left to right, top to bottom:
1 neutral (mouth closed), 2 happy (closed-mouth smile), 3 sad, 4 angry, 5 surprised (eyebrows raised,
small open "o" mouth), 6 scared, 7 thinking (eyes looking up and to the side, one eyebrow raised),
8 embarrassed (blush on the cheeks, shy smile), 9 eyes fully closed with a relaxed neutral closed mouth (blink).
Transparent background (or perfectly flat pure white #FFFFFF), no text, no labels, no grid lines.
```

### C4. Лист ртов-визем — 2048×2048, сетка 3×3

```
{STYLE}
Mouth shapes sheet for lip-sync animation of the SAME character as the reference image: nine mouths
arranged in a 3x3 grid, each mouth drawn on its own small oval patch of the character's muzzle fur color
({MUZZLE_HEX}) with the same outline style, every patch exactly the same size, front view, same scale as on
the character's face. Wide empty spacing between patches (at least 15% of the image width).
Order, left to right, top to bottom (Preston-Blair / Rhubarb set):
1 X rest - closed relaxed mouth, 2 A - closed lips pressed (M, B, P), 3 B - slightly open, teeth
slightly visible (K, S, T), 4 C - open mouth (E, EH), 5 D - wide open mouth (A, AH),
6 E - rounded open mouth (O), 7 F - small puckered round mouth (U, OO, W),
8 G - upper teeth on lower lip (F, V), 9 H - open mouth with tongue tip behind the upper teeth (L).
Transparent background (or perfectly flat pure white #FFFFFF), no text, no labels, no grid lines.
```
`{MUZZLE_HEX}`: панда — #F6E7D2, енот — #D9D6D0, выдра — #EBD9BF.

### C5. Позы всего тела — каждая отдельной картинкой, 1024×1536+, тот же масштаб, что у C1

Шаблон:
```
{STYLE}
The SAME character as the reference image, identical design, outfit, colors and proportions,
same size in the frame as the reference, full body, front view (body may turn at most 20 degrees),
both feet on the same baseline at the same height as in the reference.
POSE: {POSE}
Limbs that are not part of the gesture keep a visible gap from the torso where possible.
{TECHNICAL}
```

Позы (`{POSE}`):
1. `point` — *right arm extended to the viewer's left at shoulder height, index finger pointing, left arm relaxed down with a gap from the body, confident smile.*
2. `wave` — *right hand raised next to the head, open palm waving to the viewer, friendly open-mouth smile.*
3. `thumbsUp` — *right hand in front of the chest with a thumbs-up, left arm relaxed, happy closed-mouth smile.*
4. `explain` — *both forearms raised in front of the body, palms open and up, explaining something, slight head tilt.*
5. `think` — *right hand touching the chin, left arm across the waist, eyes looking up, thinking expression.*
6. `celebrate` — *both arms raised above the head in a V, fists closed, very happy open-mouth smile.*
7. `shrug` — *both shoulders raised, palms up to the sides, eyebrows raised, uncertain smile.*
8. `sit` — *sitting upright on an invisible stool, thighs horizontal toward the viewer, knees bent, feet flat on the baseline, hands resting on the knees* (стул в позе не рисовать).

## 4. Окружение «уютная комната ночью» (общее для всех персонажей)

### E1. Задник — одна картинка, непрозрачная, 2048×3072 (или 1536×2560)
```
{STYLE}
Empty cozy room interior at night, vertical composition, straight-on eye-level view: warm terracotta
wall (#C4633A), a large window in the upper half showing a night city skyline with lit windows, stars and a
round moon, dark red curtains on both sides, a wooden floor in the lower quarter with a round mustard rug.
The middle of the room in front of the wall is EMPTY (no furniture, no people) — furniture will be added
as separate layers. Soft warm lamp light from the left, cool moonlight from the window, gentle vignette.
No text, no characters, no animals.
```

### E2. Мебель — каждый предмет отдельно, прозрачный фон, 1536×1536
Общая строка: `{STYLE} Single isolated piece of furniture, straight-on eye-level front view matching a room seen from the front, full object inside the frame with margin, transparent background (or flat pure white #FFFFFF), no floor, no shadow, no text.`
1. `desk` — *a small wooden writing desk with one drawer, warm medium-brown wood (#A5683F), empty tabletop.*
2. `sofa` — *a cozy two-seat sofa in deep teal (#2F6F6A) with one mustard-yellow cushion.*
3. `shelf` — *a small wall shelf with five colorful books and a tiny potted succulent.*
4. `plant` — *a tall leafy monstera plant in a terracotta pot (used as a foreground element).*

## 5. Предметы — каждый предмет и каждое состояние отдельно, прозрачный фон, 1024×1024

Общая строка: `{STYLE} Single isolated object, slightly elevated three-quarter front view, centered, fills ~70% of the frame, transparent background (or flat pure white #FFFFFF), no shadow, no text.`
Состояние Б генерировать из картинки состояния А (edit), чтобы форма и ракурс совпадали.

| Предмет | Состояние А | Состояние Б | Как взаимодействует |
|---|---|---|---|
| `cup` | *a cream ceramic mug with an orange stripe and tea inside, handle on the right* (без пара — пар рисует движок) | — | берётся в руку |
| `laptop` | `closed`: *a silver laptop, lid closed* | `open`: *the same laptop open, screen glowing with a simple abstract interface (no readable text, no logos)* | меняет состояние по сценарию |
| `lamp` | `off`: *a teal desk lamp with an orange shade, light off* | `on`: *the same lamp switched on, warm bulb glowing* | свечение добавляет движок |
| `notebook` | *a closed mustard-yellow notebook with an elastic band* | `open`: *the same notebook open with doodles (no readable text)* | берётся в руку |
| `phone` | *a smartphone with a dark screen* | `on`: *the same smartphone, screen glowing* | берётся в руку |

## 6. Как передать ассеты

Структура папки (имена важны: по ним импорт понимает, что есть что):
```
assets-in/<вселенная>/
  characters/<id>/base.png              C1 (обязательно)
  characters/<id>/turnaround.png        C2 (необязательно)
  characters/<id>/expressions.png       C3 (лист 3×3) или expressions/<эмоция>.png
  characters/<id>/mouths.png            C4 (лист 3×3) или mouths/<визема>.png
  characters/<id>/poses/<поза>.png      C5: point, wave, thumbsUp, explain, think, celebrate, shrug, sit
  environment/<id>/backdrop.png         E1
  environment/<id>/furniture/<id>.png   E2
  props/<id>/<состояние>.png            O1 (единственное состояние — default.png)
```
Формат — PNG или WebP; JPEG допустим только для задника E1. Минимальный набор для первой сцены: C1, C3, C4, позы `point`, `explain`, `celebrate`, E1, `desk`, `cup`, `laptop` (оба состояния) и `lamp` (оба состояния).

## 7. Порядок работ и шлюзы

1. Владелец генерирует **только C1** для трёх персонажей (3 картинки) и выбирает одного.
2. Для выбранного: C3, C4, C5, затем окружение и предметы.
3. Импорт (`npx tsx r1/scripts/import.ts assets-in/<вселенная> <выход>`) режет, ригует, проверяет и выдаёт отчёт с замечаниями к каждой картинке. Если картинка не прошла проверку, перегенерировать нужно только её.

## 8. Что делает и проверяет импорт (готово, проверено на тестовом наборе)

| Вход | Обработка | Проверки в отчёте `import-report.json` |
|---|---|---|
| C1 `base` | вырезка фона в полном разрешении → риг (путь R): скелет biped/1, слои — та же картинка, отсечённая вокруг костей с перекрытием на суставах; голова, шея, плечи, руки, ноги — по силуэту | персонаж обрезан краем; лишние объекты; руки не отделены от торса; ноги не разделены; черты лица не найдены |
| C3 `expressions` | нарезка листа на 9 голов (оторванные слёзы, руки и блики присоединяются к своей голове), масштаб — по ширине головы базы, низ — у шеи | число фигур ≠ 9; размеры голов на листе отличаются больше чем на 15 %; рот на нейтральной голове не найден |
| C4 `mouths` | 9 вырезок-визем; место рта — по тёмному пятну нейтральной головы | число фигур ≠ 9; разный масштаб |
| C5 `poses/*` | вырезка, масштаб кадра как у базы, ноги на линии пола, своя рамка головы для замены эмоцией | рост в позе отличается от базы больше чем на 12 % (кроме `sit`); голова не похожа по размеру |
| O1 `props/<id>/<state>` | вырезка, размер в мире по типу (или `manifest.json`), точка хвата — центр масс | обрезан; фон не отделился; слишком разреженный силуэт |
| E1/E2 | задник на весь мир (глубина 0,35), мебель — слои с глубиной по раскладке комнаты | задник не вертикальный; линия пола не задана |

Отладочные картинки (`debug/`): скелет и контуры слоёв поверх базы, рамки нарезки каждого листа. Сцена берёт всё из вселенной:
`"environment": "@room"`, предметы `{"from": "laptop", …}`, персонаж по id; запуск
`npx tsx r1/scripts/scene.ts <scene.json> <out> --universe <выход импорта>`.
Кода под конкретного персонажа нет: тот же импорт обрабатывает любого двуногого персонажа, снятого по правилам §1.
