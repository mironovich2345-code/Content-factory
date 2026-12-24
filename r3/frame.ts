import type { Prepared } from './overlays.js';
type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
export function intersects(a: Box, b: Box) {
  return (
    Math.max(a.left, b.left) < Math.min(a.right, b.right) &&
    Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom)
  );
}
export function collisions(items: Box[], faces: Box[], captions: Box[]) {
  return [faces, captions].flatMap((boxes, i) =>
    items.some((a) => boxes.some((b) => intersects(a, b))) ? [i ? 'CAPTION_OVERLAP' : 'FACE_OVERLAP'] : [],
  );
}
function visible(el: Element) {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (Number(style.opacity) === 0 || style.display === 'none' || style.visibility === 'hidden')
      return false;
  }
  return true;
}
const boxes = (selector: string, root: Element | Document = document) =>
  Array.from(root.querySelectorAll(selector))
    .filter(visible)
    .map((el) => el.getBoundingClientRect());
export function inspectFrame(frame: number, layers: Prepared[]) {
  const faces = boxes('[data-face]');
  const captions = boxes('[data-captions]');
  const problems: string[] = [];
  const screen = boxes('[data-screen]')[0];
  if (
    screen &&
    captions.some((c) => c.left < screen.left || c.right > screen.right || c.bottom > screen.bottom)
  )
    problems.push('CAPTION_CLIP');
  const active: string[] = [];
  for (const { id, anchor, grid } of layers) {
    if (frame < grid.from || frame >= grid.from + grid.durationInFrames) continue;
    const device = anchor.mode === 'prop';
    const el = document.querySelector('[data-' + (device ? 'device' : 'screen') + '="' + id + '"]');
    if (!el || !visible(el) || !el.firstElementChild) {
      problems.push(id + '/MISSING');
      continue;
    }
    const viewport = el.getBoundingClientRect();
    const items = boxes('[data-id],[data-r3-cursor]', el);
    const canvas = el.closest('svg')?.getBoundingClientRect() ?? viewport;
    if (items.some((b) => intersects(b, viewport) && intersects(b, canvas))) active.push(id);
    for (const issue of collisions(device ? [viewport] : items, faces, captions))
      problems.push(id + '/' + issue);
  }
  console.log('R3FRAME ' + JSON.stringify({ frame, active, problems }));
}
