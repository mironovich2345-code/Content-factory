import React from 'react';
import { SequenceLayer } from '../r2/mg/SequenceLayer.js';
import type { Prepared } from './overlays.js';
export function Device({ layers, id }: { layers: Prepared[]; id: string }) {
  return (
    <>
      {layers.map((o) => {
        const a = o.anchor;
        if (a.mode !== 'prop' || a.prop !== id) return null;
        const [x, y, width, height] = a.rect;
        return (
          <foreignObject key={o.id} x={x} y={y} width={width} height={height} style={{ overflow: 'hidden' }}>
            <div
              data-device={o.id}
              style={{
                position: 'relative',
                width: 1080,
                height: (1080 * height) / width,
                overflow: 'hidden',
                transformOrigin: '0 0',
                transform: 'scale(' + width / 1080 + ')',
              }}
            >
              <SequenceLayer layer={o.layer} grid={o.grid} />
            </div>
          </foreignObject>
        );
      })}
    </>
  );
}
export function Screen({ layers }: { layers: Prepared[] }) {
  return (
    <>
      {layers
        .filter((o) => o.anchor.mode === 'screen')
        .map((o) => (
          <div
            key={o.id}
            data-screen={o.id}
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          >
            <SequenceLayer layer={o.layer} grid={o.grid} />
          </div>
        ))}
    </>
  );
}
