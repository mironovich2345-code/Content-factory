import React from 'react';
import { cancelRender, continueRender, delayRender, getRemotionEnvironment } from 'remotion';

const loading = new WeakMap<SVGImageElement, Promise<void>>();

export function currentSprites() {
  return Array.from(document.querySelectorAll('svg image'), (node) => loading.get(node as SVGImageElement));
}

// A preloaded HTMLImageElement does not signal paint readiness of an SVG image
// mounted at a cut. Register on the actual node before assigning its URL.
function RenderImage({ href, ...props }: React.SVGProps<SVGImageElement>) {
  const ref = React.useRef<SVGImageElement>(null);
  React.useLayoutEffect(() => {
    const node = ref.current!;
    if (!href) throw Error('Missing sprite URL');
    const handle = delayRender('R1 SVG image');
    let loaded!: () => void;
    loading.set(
      node,
      new Promise<void>((resolve) => {
        loaded = resolve;
      }),
    );
    let pending = true;
    function done() {
      if (pending) {
        loaded();
        loading.delete(node);
        continueRender(handle);
      }
      pending = false;
    }
    function failed() {
      cancelRender(new Error('Failed to load R1 sprite'));
    }
    node.addEventListener('load', done, { once: true });
    node.addEventListener('error', failed, { once: true });
    node.setAttribute('href', href);
    return () => {
      node.removeEventListener('load', done);
      node.removeEventListener('error', failed);
      done();
    };
  }, [href]);
  return <image {...props} ref={ref} />;
}

export function SpriteImage(props: React.SVGProps<SVGImageElement>) {
  return getRemotionEnvironment().isRendering ? (
    <RenderImage key={props.href} {...props} />
  ) : (
    <image {...props} />
  );
}
