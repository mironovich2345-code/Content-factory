import path from 'node:path';
import { PROJECT_ROOT, resolveProjectPath } from '../src/config/env.js';
import { buildGallery } from '../src/video/gallery/build.js';

/** npx tsx scripts/build-gallery.ts [--out <dir>] [--with-episode] */
const args = process.argv.slice(2);
const outArg = args.indexOf('--out');
await buildGallery({
  outDir: outArg >= 0 ? resolveProjectPath(args[outArg + 1]!) : path.join(PROJECT_ROOT, 'out', 'gallery'),
  withEpisode: args.includes('--with-episode'),
});
