# QC · FAIL

r2/qc/examples/fixtures/truncated.mp4
Без сцены

180×320 · 30 FPS · ? кадров · 2 с · h264 · аудио есть

## Диагностика

- **FAIL · DECODE** · 0.000–2.000 с  — Ошибка декодирования видео: Error: [h264 @ 0x55ebb50a7d80] Invalid NAL unit size (2905 > 727).
[h264 @ 0x55ebb50a7d80] missing picture in access unit with size 731
[in#0/mov,mp4,m4a,3gp,3g2,mj2 @ 0x55ebb4fcf0c0] corrupt input packet in stream 0
[in#0/mov,mp4,m4a,3gp,3g2,mj2  Проверьте целостность потока и повторите экспорт.
- **FAIL · AUDIO_DECODE** · 0.000–2.000 с  — Ошибка декодирования звука: Error: [mov,mp4,m4a,3gp,3g2,mj2 @ 0x55f2c7479380] stream 1, offset 0x23f47: partial file
 Перекодируйте звуковую дорожку.

## Требуют Chromium, не проверялись

- Точные размеры шрифта и глифов после загрузки шрифтов
- Переносы, обрезка и многоточия в DOM, SVG getBBox
- Маски, фильтры, реальная видимость, контраст и наложения при анимации
