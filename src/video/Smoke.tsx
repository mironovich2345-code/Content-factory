import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';

/**
 * Технический smoke-тест Remotion (НЕ движок анимации).
 * Нужен только чтобы убедиться, что сборка и рендер работают на машине владельца.
 */
export const Smoke: React.FC = () => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ backgroundColor: '#1f2430', alignItems: 'center', justifyContent: 'center' }}>
      <svg width="360" height="360" viewBox="0 0 120 120" style={{ opacity }}>
        {/* условный силуэт: серая голова, белая рубашка, красный галстук */}
        <polygon points="30,30 40,8 50,28" fill="#8a8f98" />
        <polygon points="70,28 80,8 90,30" fill="#8a8f98" />
        <circle cx="60" cy="45" r="28" fill="#8a8f98" />
        <rect x="32" y="72" width="56" height="40" rx="8" fill="#111" />
        <polygon points="52,72 68,72 60,84" fill="#fff" />
        <polygon points="57,80 63,80 64,104 60,110 56,104" fill="#d62828" />
      </svg>
      <div style={{ color: 'white', fontSize: 56, fontFamily: 'sans-serif', marginTop: 24, opacity }}>CF-01 · Remotion OK</div>
    </AbsoluteFill>
  );
};
