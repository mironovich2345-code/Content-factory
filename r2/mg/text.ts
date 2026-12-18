// Measure the actual laid-out content, after flex, icons, padding and font shaping.
// Do not treat a scrolling viewport or an animated reveal as a text container.
export function clippedText() {
  const hits = new Map<string, string>();
  for (const el of document.querySelectorAll<HTMLElement>('[data-id] div, [data-id] span')) {
    if (!el.textContent || getComputedStyle(el).textOverflow !== 'ellipsis') continue;
    const owner = el.closest<HTMLElement>('[data-id]')!;
    const id = owner.dataset.id!;
    if (
      el.scrollWidth > el.clientWidth ||
      el.scrollHeight > el.clientHeight ||
      el.offsetHeight > owner.clientHeight
    )
      hits.set(
        id,
        el.scrollWidth +
          '×' +
          el.scrollHeight +
          ' / ' +
          el.clientWidth +
          '×' +
          Math.min(owner.clientHeight, el.clientHeight),
      );
  }
  return [...hits];
}

export function svgTextErrors(minimum: number) {
  const hits = new Map<string, string>();
  for (const text of document.querySelectorAll<SVGTextElement>('svg text')) {
    const box = text.getBBox(),
      view = text.ownerSVGElement!.viewBox.baseVal;
    if (
      box.x < -2 ||
      box.y < -2 ||
      box.x + box.width > view.width + 2 ||
      box.y + box.height > view.height + 2 ||
      parseFloat(getComputedStyle(text).fontSize) < minimum
    )
      hits.set(text.closest<HTMLElement>('[data-id]')!.dataset.id!, 'SVG ' + JSON.stringify(box));
  }
  return [...hits];
}
