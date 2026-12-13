import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assetsOf } from './library.js';
import { UniversePackSchema } from './library.js';
import type { Materials, SceneDef } from './types.js';

/** CF-09: рабочий каталог запуска — файлы сцен GPT + сгенерированная нами точка входа. Код GPT не исполняется на этом этапе. */
export function writeWorkspace(workDir: string, m: Materials, scenes: SceneDef[]): { totalFrames: number } {
  rmSync(path.join(workDir, 'scenes'), { recursive: true, force: true });
  mkdirSync(path.join(workDir, 'scenes'), { recursive: true });
  const ordered = [...scenes].sort((a, b) => a.startSec - b.startSec);
  const assets = m.library !== undefined ? assetsOf(UniversePackSchema.parse(m.library)) : {};
  const imports: string[] = [];
  const items: string[] = [];
  let totalFrames = 0;
  ordered.forEach((s, i) => {
    writeFileSync(path.join(workDir, 'scenes', `${s.id}.tsx`), s.component);
    imports.push(`import S${i} from './scenes/${s.id}.tsx';`);
    const startFrame = Math.round(s.startSec * m.fps);
    const next = ordered[i + 1];
    const endFrame = next ? Math.round(next.startSec * m.fps) : Math.max(startFrame + 1, Math.round(m.totalSec * m.fps));
    totalFrames = Math.max(totalFrames, endFrame);
    const lines = m.lines.filter((l) => l.startSec >= s.startSec - 1e-6 && l.startSec < (next?.startSec ?? Infinity) - 1e-6).map((l) => ({ id: l.id, text: l.text, actor: l.actor, t: Math.max(0, l.startSec - s.startSec), d: l.durSec }));
    const phrases = m.lines.filter((l) => lines.some((x) => x.id === l.id)).flatMap((l) => {
      const ps = l.phrases?.length ? l.phrases : [{ text: l.text, at: 0 }];
      return ps.map((p, k) => ({ text: p.text, start: l.startSec + p.at - s.startSec, end: k + 1 < ps.length ? l.startSec + ps[k + 1]!.at - s.startSec : l.startSec + l.durSec - s.startSec }));
    });
    items.push(`  { id: ${JSON.stringify(s.id)}, startFrame: ${startFrame}, durationFrames: ${endFrame - startFrame}, subtitlePos: ${JSON.stringify(s.subtitlePos)}, info: { id: ${JSON.stringify(s.id)}, duration: ${((endFrame - startFrame) / m.fps).toFixed(3)}, fps: ${m.fps}, lines: ${JSON.stringify(lines)}, look: ${JSON.stringify(m.look)}, assets: ${JSON.stringify(assets)} }, phrases: ${JSON.stringify(phrases)}, Component: S${i} },`);
  });
  writeFileSync(path.join(workDir, 'scenes.tsx'), `${imports.join('\n')}\nimport type { RuntimeScene } from '@cf/runtime';\nexport const scenes: RuntimeScene[] = [\n${items.join('\n')}\n];\n`);
  writeFileSync(path.join(workDir, 'entry.tsx'), [
    "import React from 'react';",
    "import { Composition, registerRoot } from 'remotion';",
    "import { GptNativeVideo } from '@cf/runtime';",
    "import { scenes } from './scenes.tsx';",
    `const Video = () => <GptNativeVideo scenes={scenes} />;`,
    `const Root = () => <Composition id="GptNative" component={Video} durationInFrames={${totalFrames}} fps={${m.fps}} width={1080} height={1920} />;`,
    'registerRoot(Root);',
    '',
  ].join('\n'));
  return { totalFrames };
}
