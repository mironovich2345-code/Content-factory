// Фиктивный дочерний процесс рендера для тестов renderRunner: поведение задаётся переменной FAKE_MODE.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

process.once('message', (spec) => {
  const mode = process.env.FAKE_MODE ?? 'ok';
  // «Chromium»: внук, который сам не завершится (проверка очистки группы процессов)
  const grandchild = spawn('sleep', ['300'], { stdio: 'ignore' });
  writeFileSync(`${spec.out}.grandchild.pid`, String(grandchild.pid));
  process.send({ type: 'stage', stage: 'browser' });
  process.send({ type: 'stage', stage: 'frames' });
  const total = spec.frameRange ? spec.frameRange[1] - spec.frameRange[0] + 1 : 10;
  process.send({ type: 'progress', rendered: Math.floor(total / 2), encoded: 0, total });
  if (mode === 'ok') {
    writeFileSync(spec.out, 'video');
    process.send({ type: 'done', ms: 5, frames: total, bundleMs: 1, browserMs: 1 });
    setTimeout(() => process.exit(0), 20);
  } else if (mode === 'timeout') {
    process.send({ type: 'error', message: 'waiting for the page to render the React component at frame 74 failed: timeout 33000ms exceeded', stage: 'frames', lastFrame: 74 });
    setTimeout(() => process.exit(1), 20);
  } else if (mode === 'hang') {
    // завис навсегда — должен сработать общий тайм-аут задачи
  } else if (mode === 'die') {
    process.kill(process.pid, 'SIGKILL');
  }
});
