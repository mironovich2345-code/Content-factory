// Синтетическая тестовая вселенная из Twemoji (CC-BY 4.0): проверка нарезки и импорта, не художественный результат.
// Запуск: node r1/scripts/testdata/make-test-universe.cjs <папка svg Twemoji> <выход>  (вселенная появится в <выход>/demo)
const TW = process.argv[2], OUT = process.argv[3];
const jobs = [];
const one = (file, code, W, H, box, bg) => jobs.push({ file, W, H, bg, items: [{ code, ...box }] });
const grid = (file, codes, W, bg, draw) => { const c = W / 3; jobs.push({ file, W, H: W, bg, items: codes.map((code, i) => ({ code, draw, x: (i % 3) * c + c * 0.2, y: Math.floor(i / 3) * c + c * 0.2, w: c * 0.6, h: c * 0.6 })) }); };
const U = OUT + '/demo';
one(U + '/characters/hero/base.png', '1f9cd-1f3fd', 1024, 1536, { x: 112, y: 100, w: 800, h: 1330 }, '#ffffff');
grid(U + '/characters/hero/expressions.png', ['1f610', '1f60a', '1f622', '1f620', '1f62e', '1f628', '1f914', '1f633', '1f60c'], 2048, '#ffffff');
grid(U + '/characters/hero/mouths.png', [0, 1, 2, 3, 4, 5, 6, 7, 8], 2048, null, 'mouth');
one(U + '/characters/hero/poses/celebrate.png', '1f483', 1024, 1536, { x: 112, y: 100, w: 800, h: 1330 }, null);
one(U + '/props/cup/default.png', '2615', 800, 800, { x: 100, y: 100, w: 600, h: 600 }, '#ffffff');
one(U + '/props/laptop/closed.png', '1f4bb', 800, 800, { x: 100, y: 100, w: 600, h: 600 }, null);
one(U + '/props/laptop/open.png', '1f5a5', 800, 800, { x: 100, y: 100, w: 600, h: 600 }, null);
one(U + '/environment/room/furniture/sofa.png', '1f6cb', 1024, 1024, { x: 80, y: 80, w: 864, h: 864 }, null);
one(U + '/environment/room/furniture/plant.png', '1fab4', 1024, 1024, { x: 80, y: 80, w: 864, h: 864 }, null);
jobs.push({ file: U + '/environment/room/backdrop.png', W: 1024, H: 1536, bg: null, backdrop: true, items: [] });
(async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { default: { chromium } } = await import(require.resolve('/opt/node22/lib/node_modules/playwright'));
  const svg = (c) => 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(TW, c + '.svg')).toString('base64');
  const b = await chromium.launch(); const p = await b.newPage();
  for (const j of jobs) {
    const items = j.items.map((it) => it.draw ? it : { ...it, href: svg(it.code) });
    const b64 = await p.evaluate(async ({ j, items }) => {
      const cv = globalThis.document.createElement('canvas'); cv.width = j.W; cv.height = j.H; const g = cv.getContext('2d');
      if (j.bg) { g.fillStyle = j.bg; g.fillRect(0, 0, j.W, j.H); }
      if (j.backdrop) { const gr = g.createLinearGradient(0, 0, 0, j.H); gr.addColorStop(0, '#2c3e66'); gr.addColorStop(0.8, '#c4633a'); gr.addColorStop(0.8, '#8a5a3c'); gr.addColorStop(1, '#6d4630'); g.fillStyle = gr; g.fillRect(0, 0, j.W, j.H); g.fillStyle = '#f6d98a'; g.fillRect(560, 260, 320, 420); }
      for (const it of items) {
        if (it.draw === 'mouth') { const k = it.code; g.fillStyle = '#f6e7d2'; g.strokeStyle = '#3b2417'; g.lineWidth = 10; g.beginPath(); g.ellipse(it.x + it.w / 2, it.y + it.h / 2, it.w / 2, it.h / 3, 0, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#5a1e1e'; g.beginPath(); g.ellipse(it.x + it.w / 2, it.y + it.h / 2, it.w * (0.12 + 0.03 * k), 4 + it.h * 0.025 * k, 0, 0, 7); g.fill(); continue; }
        const im = new globalThis.Image(); im.src = it.href; await im.decode(); g.drawImage(im, it.x, it.y, it.w, it.h);
      }
      return cv.toDataURL('image/png').split(',')[1];
    }, { j, items });
    fs.mkdirSync(path.dirname(j.file), { recursive: true }); fs.writeFileSync(j.file, Buffer.from(b64, 'base64'));
  }
  await b.close(); console.log('ok', jobs.length);
})();
