import React from 'react';
import { AbsoluteFill } from 'remotion';
import { Apron, appear, Bokeh, Cam, ease, FlatCap, Frame, Gena, Grade, hash, kf, ln, lt, noise, P, ph, Suspenders, Visor, VRHeadset, type Timeline } from '../kit.js';
import type { ReelDef, Shot } from '../Reel.js';
import { BigPaw, CommentBubble, Label, LinGrad, RadGrad, Rays, TimelineUI, wordAt } from '../scenes.js';
import { ServiceApp } from './r1.js';

// ------------------------------------------------------------------ сцена презентации

function Stage({ t, screen }: { t: number; screen: React.ReactNode }) {
  return (
    <g>
      <defs>
        <LinGrad id="stagebg" stops={[[0, '#0b0d18'], [1, '#05060b']]} />
        <RadGrad id="spot" stops={[[0, '#fff6e0', 0.55], [1, '#fff6e0', 0]]} />
      </defs>
      <rect x={-600} y={-600} width={2400} height={3200} fill="url(#stagebg)" />
      <g transform="translate(540 640)">
        <rect x={-470} y={-330} width={940} height={560} rx={20} fill="#0f1220" stroke="#2a3050" strokeWidth={8} />
        <g>{screen}</g>
      </g>
      <Bokeh t={t} n={10} seed={21} color="#6f8cff" area={[-200, 0, 1500, 300]} o={0.18} />
      <rect x={-600} y={1600} width={2400} height={1000} fill="#121420" />
      <path d="M -600 1600 L 1680 1600" stroke="#2a3050" strokeWidth={6} />
      <ellipse cx={540} cy={1640} rx={420} ry={70} fill="url(#spot)" />
      <path d="M 300 -400 L 780 -400 L 980 1640 L 100 1640 Z" fill="#fff6e0" opacity={0.07} />
      {/* зрители — силуэты голов */}
      {Array.from({ length: 9 }, (_, i) => (
        <ellipse key={i} cx={-60 + i * 150 + (i % 2) * 40} cy={1900 + (i % 2) * 30} rx={70} ry={80} fill="#05060a" />
      ))}
    </g>
  );
}

/** Тарелка с «макарониной» из киноплёнки. */
function FilmPlate({ k, t }: { k: number; t: number }) {
  return (
    <g>
      <ellipse cx={0} cy={0} rx={300} ry={120} fill="#f4f1ea" stroke="#111" strokeWidth={8} />
      <ellipse cx={0} cy={0} rx={200} ry={76} fill="none" stroke="#d9d3c6" strokeWidth={6} />
      <path d="M -380 40 L -380 -60 M -392 -60 L -392 -20 M -368 -60 L -368 -20" stroke="#bfc6cf" strokeWidth={10} strokeLinecap="round" />
      <path d="M 380 40 L 380 -70" stroke="#bfc6cf" strokeWidth={16} strokeLinecap="round" />
      {k > 0 && (
        <g transform={`translate(0 ${-(1 - k) * 700})`}>
          <path d={`M -120 0 C -60 ${-50 - noise(t * 4, 1) * 8} 20 50 120 -10`} stroke="#1a1a1a" strokeWidth={46} fill="none" strokeLinecap="round" />
          {Array.from({ length: 10 }, (_, i) => (
            <rect key={i} x={-110 + i * 23} y={-8 + Math.sin(i * 0.9) * 22} width={10} height={8} fill="#e9e3d6" />
          ))}
        </g>
      )}
    </g>
  );
}

const s1 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  // хук: пустая тарелка, лапа кладёт плёнку, отъезд — Геннадий на сцене
  const drop = kf(t, [[0.35, 0], [0.75, 1]], ease.back);
  const pull = kf(t, [[1.15, 0], [2.0, 1]]);
  return (
    <>
      <Frame bg="#05060b">
        <Cam t={t} z={kf(pull, [[0, 3.2], [1, 1.25]], ease.lin)} x={kf(pull, [[0, 540], [1, 540]], ease.lin)} y={kf(pull, [[0, 1500], [1, 1060]], ease.lin)}>
          <Stage t={now} screen={<Label x={0} y={70} text="?" size={300} c="#C8232C" />} />
          <Gena t={t} x={540} y={1760} s={1.05} costume="turtleneck" pose={[[0, 'sit'], [1.3, 'explain']]} emo={[[0, 'confident'], [1.6, 'sarcastic']]} talk={pull > 0.3} now={now} />
          <rect x={150} y={1380} width={780} height={60} fill="#2a1d16" stroke="#111" strokeWidth={8} />
          <rect x={150} y={1440} width={780} height={400} fill="#1d140f" />
          <g transform="translate(540 1370) scale(0.55)">
            <FilmPlate k={drop} t={t} />
          </g>
          {t < 1.1 && <BigPaw x={kf(t, [[0, 900], [0.75, 640], [1.1, 900]])} y={kf(t, [[0, 1000], [0.75, 1250], [1.1, 1000]])} rot={210} s={0.55} sleeve="#151515" fur="#8F8F8F" />}
        </Cam>
      </Frame>
      <Grade vignette={0.75} glow={{ x: 540, y: 1200, r: 700, c: '#fff1d0', o: 0.25 }} />
    </>
  );
};

function Slide({ t, now, tl }: { t: number; now: number; tl: Timeline }) {
  const pay = wordAt(tl, 1, 'платить');
  const mach = wordAt(tl, 2, 'машина');
  const k1 = appear(now, pay - 0.1, 0.25);
  const k2 = appear(now, mach - 0.15, 0.3);
  return (
    <g>
      {k2 < 1 && (
        <g opacity={1 - k2}>
          <Label x={0} y={-200} text="РУЧНОЙ МОНТАЖ" size={64} c="#fff" />
          <g transform="translate(-200 40)">
            <rect x={-120} y={-90} width={240} height={160} rx={14} fill="#1b2030" stroke="#3a4260" strokeWidth={6} />
            <circle cx={0} cy={-150} r={50} fill="#8F8F8F" />
            <path d="M -40 -120 Q 0 -100 40 -120" stroke="#5bd1ff" strokeWidth={6} fill="none" />
            <ellipse cx={40} cy={-170} rx={8} ry={14} fill="#5bd1ff" transform={`translate(0 ${(t * 60) % 40})`} />
          </g>
          <g transform={`translate(200 40) scale(${0.6 + 0.4 * k1})`} opacity={k1}>
            <rect x={-130} y={-80} width={260} height={150} rx={20} fill="#2fb36b" />
            <Label x={0} y={30} text="₽" size={110} c="#fff" />
            <path d="M -150 -100 L 150 90 M 150 -100 L -150 90" stroke="#C8232C" strokeWidth={22} strokeLinecap="round" />
          </g>
        </g>
      )}
      {k2 > 0 && (
        <g opacity={k2} transform={`scale(${0.8 + 0.2 * k2})`}>
          <Label x={0} y={-200} text="АВТОМАТИЧЕСКИ" size={64} c="#5bd1ff" />
          <g transform={`rotate(${Math.sin(t * 3) * 6})`}>
            <rect x={-180} y={-60} width={360} height={200} rx={24} fill="#1b2030" stroke="#5bd1ff" strokeWidth={8} />
            <circle cx={-70} cy={30} r={28} fill="#5bd1ff" />
            <circle cx={70} cy={30} r={28} fill="#5bd1ff" />
            <rect x={-60} y={90} width={120} height={16} rx={8} fill="#5bd1ff" />
            <path d="M 0 -60 L 0 -120" stroke="#5bd1ff" strokeWidth={10} />
            <circle cx={0} cy={-130} r={16} fill="#C8232C" />
          </g>
        </g>
      )}
    </g>
  );
}

const s2 = (tl: Timeline): Shot['render'] => (t, _d, now) => {
  const second = now > ph(tl, 2) - 0.05;
  return (
    <>
      <Frame bg="#05060b">
        <Cam t={t} z={second ? 1.9 : kf(t, [[0, 1.12], [2.5, 1.25]])} x={second ? 600 : 540} y={second ? 1000 : 1080} r={second ? -4 : 0}>
          <Stage t={now} screen={<Slide t={t} now={now} tl={tl} />} />
          <Gena t={t} x={540} y={1760} s={1.05} costume="turtleneck" pose={[[0, 'clicker'], [1.4, 'explain'], [ph(tl, 2) - (now - t), 'point']]} emo={[[0, 'confident'], [1.0, 'sarcastic'], [ph(tl, 2) - (now - t) + 0.4, 'pleased']]} talk now={now} headTurn={second ? -0.2 : 0} />
        </Cam>
      </Frame>
      <Grade vignette={0.75} glow={{ x: 540, y: 640, r: 650, c: '#5b7bff', o: 0.3 }} />
    </>
  );
};

// ------------------------------------------------------------------ эпохи

function Scratches({ t }: { t: number }) {
  const f = Math.floor(t * 24);
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <svg width={1080} height={1920}>
        {Array.from({ length: 4 }, (_, i) => (hash(`sc${f}-${i}`) > 0.5 ? <line key={i} x1={hash(`x${f}${i}`) * 1080} y1={0} x2={hash(`x${f}${i}`) * 1080 + 10} y2={1920} stroke="#fff" strokeWidth={2} opacity={0.35} /> : null))}
        {Array.from({ length: 6 }, (_, i) => (
          <circle key={`d${i}`} cx={hash(`dx${f}${i}`) * 1080} cy={hash(`dy${f}${i}`) * 1920} r={2 + hash(`dr${f}${i}`) * 5} fill="#000" opacity={0.4} />
        ))}
      </svg>
    </AbsoluteFill>
  );
}

const s3: Shot['render'] = (t, _d, now) => {
  // 1900-е: стиральная доска, пена, патефон
  const scrub = Math.sin(t * 12) * 30;
  return (
    <AbsoluteFill style={{ filter: 'sepia(0.9) contrast(1.15) brightness(0.95)' }}>
      <Frame bg="#3a2a1a">
        <Cam t={t} z={kf(t, [[0, 1.3], [2.2, 1.42]])} x={540} y={1000}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#b89b72" />
          {Array.from({ length: 12 }, (_, i) => (
            <rect key={i} x={-300 + i * 140} y={-300} width={6} height={1500} fill="#9c805a" />
          ))}
          <rect x={-300} y={1200} width={1700} height={1200} fill="#6b5236" />
          <g transform="translate(880 1060)">
            <rect x={-60} y={0} width={120} height={140} fill="#5a3b22" stroke="#111" strokeWidth={6} />
            <path d="M 0 0 L -10 -120 M -10 -120 C -120 -160 -200 -320 -120 -380 C -40 -300 60 -260 140 -300 C 120 -200 40 -140 -10 -120 Z" fill="#c9a24a" stroke="#111" strokeWidth={6} />
            {[0, 1, 2].map((i) => (
              <text key={i} x={60 + i * 40} y={-260 - ((t * 60 + i * 50) % 140)} fontSize={50} fill="#3a2a1a" opacity={0.7}>
                ♪
              </text>
            ))}
          </g>
          <Gena t={t} x={500} y={1760} s={1.12} costume="vest" pose="scrub" poseFix={{ rBend: 70 + scrub * 0.4, lBend: 70 - scrub * 0.4 }} emo={[[0, 'tired'], [1.2, 'annoyed']]} extra={{ head: <FlatCap />, body: <Suspenders /> }} lookY={0.7} />
          <g transform="translate(500 1420)">
            <rect x={-130} y={-300} width={260} height={360} rx={16} fill="#c8b48e" stroke="#111" strokeWidth={7} />
            {Array.from({ length: 9 }, (_, i) => (
              <path key={i} d={`M -110 ${-260 + i * 34} Q 0 ${-245 + i * 34} 110 ${-260 + i * 34}`} stroke="#8c7a58" strokeWidth={6} fill="none" />
            ))}
            <path d="M -320 0 L 320 0 L 270 260 L -270 260 Z" fill="#8a8f96" stroke="#111" strokeWidth={8} />
            {Array.from({ length: 14 }, (_, i) => (
              <circle key={i} cx={-260 + i * 40 + noise(t * 3, i) * 8} cy={-10 - hash(`f${i}`) * 50 - Math.abs(Math.sin(t * 4 + i)) * 20} r={18 + hash(`fr${i}`) * 22} fill="#fff" stroke="#bbb" strokeWidth={3} />
            ))}
          </g>
        </Cam>
      </Frame>
      <Grade vignette={0.85} />
      <Scratches t={now} />
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', top: 250, width: '100%', textAlign: 'center', fontFamily: 'Montserrat', fontWeight: 800, fontSize: 70, color: '#f5e7c8', letterSpacing: 8, textShadow: '0 4px 12px #000' }}>1900</div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const s4: Shot['render'] = (t, d) => {
  // 1950-е: барабан → башня тарелок, одна падает
  const fall = kf(t, [[d - 0.45, 0], [d - 0.1, 1]], ease.in);
  return (
    <>
      <Frame bg="#bfe7df">
        <Cam t={t} z={kf(t, [[0, 2.4], [0.35, 1.35]])} x={540} y={kf(t, [[0, 900], [0.35, 1000]])}>
          <rect x={-300} y={-300} width={1700} height={1600} fill="#a8ddd3" />
          {Array.from({ length: 12 }, (_, r) =>
            Array.from({ length: 10 }, (__, c) => (
              <rect key={`${r}-${c}`} x={-300 + c * 170} y={1300 + r * 85} width={85} height={85} fill={(r + c) % 2 ? '#111' : '#f3ecdc'} />
            )),
          )}
          <rect x={60} y={500} width={300} height={560} rx={70} fill="#f4b6b0" stroke="#111" strokeWidth={8} />
          <rect x={300} y={640} width={20} height={120} rx={10} fill="#d0d0d0" />
          <g transform="translate(840 820)">
            <rect x={-170} y={-200} width={340} height={400} rx={30} fill="#f3ecdc" stroke="#111" strokeWidth={8} />
            <circle r={120} fill="#2c4a6e" stroke="#111" strokeWidth={8} />
            <circle r={90} fill="#5f8fc0" />
            <g transform={`rotate(${t * 400})`}>
              <path d="M -60 -20 Q 0 -70 60 -20" stroke="#fff" strokeWidth={10} fill="none" />
            </g>
          </g>
          <Gena t={t} x={400} y={1780} s={1.1} costume="shirt" pose={[[0, 'holdCup'], [d - 0.5, 'shrug']]} emo={[[0, 'tired'], [d - 0.4, 'scared']]} extra={{ body: <Apron /> }} />
          <rect x={560} y={1250} width={520} height={60} fill="#f4b6b0" stroke="#111" strokeWidth={6} />
          <g transform="translate(800 1250)">
            {Array.from({ length: 10 }, (_, i) => (
              <ellipse key={i} cx={Math.sin(t * 5 + i) * i * 1.5} cy={-i * 22} rx={110} ry={20} fill="#fbf7ef" stroke="#111" strokeWidth={5} />
            ))}
          </g>
          {fall > 0 && fall < 1 && <ellipse cx={860 + fall * 120} cy={1030 + fall * 600} rx={90} ry={18} fill="#fbf7ef" stroke="#111" strokeWidth={5} transform={`rotate(${fall * 200} ${860 + fall * 120} ${1030 + fall * 600})`} />}
        </Cam>
      </Frame>
      <Grade vignette={0.5} warm={0.4} />
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', top: 250, width: '100%', textAlign: 'center', fontFamily: 'Montserrat', fontWeight: 800, fontSize: 70, color: '#fff', letterSpacing: 8, WebkitTextStroke: '8px #111', paintOrder: 'stroke fill' }}>1955</div>
      </AbsoluteFill>
    </>
  );
};

const s5: Shot['render'] = (t, d) => {
  // 1980-е: счёты, бумаги, в конце — «пуф» и компьютер
  const poof = kf(t, [[d - 0.45, 0], [d - 0.15, 1]]);
  return (
    <>
      <Frame bg="#4a3524">
        <Cam t={t} z={kf(t, [[0, 1.3], [d, 1.45]])} x={540} y={1050}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#6e4f33" />
          {Array.from({ length: 14 }, (_, i) => (
            <rect key={i} x={-300 + i * 130} y={-300} width={64} height={1700} fill="#7c5a3b" />
          ))}
          <rect x={160} y={200} width={760} height={110} rx={10} fill="#e9e3cf" />
          {[0, 1].map((k) => (
            <rect key={k} x={220 + k * 380} y={230} width={300} height={50} rx={6} fill="#fff6c4" opacity={0.8 + noise(t * 20, k) * 0.2} />
          ))}
          <Gena t={t} x={500} y={1640} s={1.1} costume="shirt" pose="computer" emo={[[0, 'thoughtful'], [d * 0.5, 'despair']]} extra={{ head: <Visor /> }} lookY={0.8} />
          <rect x={-300} y={1360} width={1700} height={900} fill="#5a3b22" stroke="#111" strokeWidth={8} />
          {Array.from({ length: 7 }, (_, i) => (
            <rect key={i} x={-60 + (i % 2) * 14} y={1180 - i * 30} width={240} height={240} fill="#f4efe2" stroke="#111" strokeWidth={4} transform={`rotate(${(hash(`pp${i}`) - 0.5) * 8} 60 ${1300 - i * 30})`} />
          ))}
          <g transform="translate(760 1470) scale(0.8)" opacity={1 - poof}>
            <rect x={-200} y={-140} width={400} height={240} rx={14} fill="#8a5a2b" stroke="#111" strokeWidth={8} />
            {Array.from({ length: 5 }, (_, r) => (
              <g key={r}>
                <line x1={-180} y1={-100 + r * 48} x2={180} y2={-100 + r * 48} stroke="#333" strokeWidth={5} />
                {Array.from({ length: 6 }, (_, c) => (
                  <circle key={c} cx={-150 + c * 40 + (hash(`ab${r}${c}`) > 0.5 ? Math.min(1, ((t * 6 + r) % 3) / 1) * 120 : 0)} cy={-100 + r * 48} r={16} fill={r % 2 ? '#C8232C' : '#f3ecdc'} stroke="#111" strokeWidth={3} />
                ))}
              </g>
            ))}
          </g>
          {poof > 0 && (
            <g transform={`translate(700 1240) scale(${ease.back(poof)})`}>
              <rect x={-190} y={-200} width={380} height={280} rx={30} fill="#e9e3cf" stroke="#111" strokeWidth={8} />
              <rect x={-150} y={-170} width={300} height={200} rx={18} fill="#103a1c" />
              <Label x={0} y={-60} text="C:\>_" size={54} c="#3cff7a" />
              <rect x={-220} y={90} width={440} height={60} rx={10} fill="#d9d2bf" stroke="#111" strokeWidth={6} />
            </g>
          )}
          {poof > 0 && poof < 1 && Array.from({ length: 8 }, (_, i) => <circle key={i} cx={700 + Math.cos(i) * 220 * poof} cy={1240 + Math.sin(i) * 160 * poof} r={60 * (1 - poof)} fill="#fff" opacity={0.8} />)}
        </Cam>
      </Frame>
      <Grade vignette={0.6} warm={0.6} />
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', top: 250, width: '100%', textAlign: 'center', fontFamily: 'Montserrat', fontWeight: 800, fontSize: 70, color: '#ffe08a', letterSpacing: 8, WebkitTextStroke: '8px #111', paintOrder: 'stroke fill' }}>1984</div>
      </AbsoluteFill>
    </>
  );
};

const s6: Shot['render'] = (t, d, now) => {
  // сегодня: голограмма таймлайна, VR, смахивает её
  const swipe = kf(t, [[d - 0.7, 0], [d - 0.25, 1]], ease.in);
  return (
    <>
      <Frame bg="#070a14">
        <Cam t={t} z={kf(t, [[0, 1.2], [d, 1.35]])} x={540} y={1000}>
          <rect x={-300} y={-300} width={1700} height={2600} fill="#0a0e1c" />
          <Bokeh t={now} n={14} seed={26} color="#5b7bff" o={0.25} />
          <g transform={`translate(${-swipe * 1300} ${-swipe * 120}) rotate(${-swipe * 12} 540 700)`} opacity={0.9}>
            <TimelineUI x={110} y={460} w={860} h={480} t={t} night={0} />
            <rect x={110} y={460} width={860} height={480} rx={18} fill="#5bd1ff" opacity={0.12} />
          </g>
          <Gena t={t} x={560} y={1780} s={1.1} costume="turtleneck" pose={[[0, 'vr'], [d - 0.8, 'present']]} emo={[[0, 'confident'], [d - 0.7, 'sarcastic']]} extra={{ head: <VRHeadset glow={0.5 + 0.5 * Math.sin(t * 6)} /> }} />
        </Cam>
      </Frame>
      <Grade vignette={0.7} glow={{ x: 540, y: 700, r: 650, c: '#5bd1ff', o: 0.3 }} />
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', top: 250, width: '100%', textAlign: 'center', fontFamily: 'Montserrat', fontWeight: 800, fontSize: 70, color: '#5bd1ff', letterSpacing: 8, WebkitTextStroke: '8px #111', paintOrder: 'stroke fill' }}>СЕЙЧАС</div>
      </AbsoluteFill>
    </>
  );
};

const s7 = (tl: Timeline): Shot['render'] => (t, _d, now) => (
  <>
    <Frame bg="#0a0e1c">
      <defs>
        <RadGrad id="ui2" stops={[[0, '#2b3f7a'], [1, '#070a14']]} />
      </defs>
      <rect x={0} y={0} width={1080} height={1920} fill="url(#ui2)" />
      <Bokeh t={now} n={12} seed={27} color="#5bd1ff" o={0.2} />
      <Cam t={t} z={kf(t, [[0, 0.78], [3.6, 0.85]])} x={540} y={880} hand={0.5}>
        <ServiceApp tl={tl} now={now} p={8} t={t} title="Загрузка" />
      </Cam>
    </Frame>
    <Grade vignette={0.4} />
  </>
);

const s8: Shot['render'] = (t, _d, now) => (
  // мастерская: уважение к авторскому монтажу
  <>
    <Frame bg="#2a1a10">
      <Cam t={t} z={kf(t, [[0, 1.0], [2.8, 1.1]])} x={kf(t, [[0, 540], [2.8, 580]])} y={1080}>
        <defs>
          <LinGrad id="ws" stops={[[0, '#3b2618'], [1, '#1a0f08']]} />
        </defs>
        <rect x={-300} y={-300} width={1700} height={2600} fill="url(#ws)" />
        <circle cx={300} cy={600} r={420} fill="#ffb347" opacity={0.15} />
        <path d="M 300 300 L 300 470" stroke="#111" strokeWidth={6} />
        <path d="M 230 470 L 370 470 L 330 420 L 270 420 Z" fill="#c9933b" />
        <Gena t={t} who="client" x={300} y={1760} s={0.95} pose="computer" emo="thoughtful" lookY={0.8} uid="owl" />
        <rect x={-80} y={1330} width={760} height={60} fill="#6b4226" stroke="#111" strokeWidth={8} />
        {[120, 420].map((x, i) => (
          <g key={x} transform={`translate(${x} 1300) rotate(${t * (i ? -90 : 90)})`}>
            <circle r={110} fill="#222" stroke="#111" strokeWidth={6} />
            {[0, 1, 2].map((k) => (
              <circle key={k} cx={Math.cos((k * 2 * Math.PI) / 3) * 55} cy={Math.sin((k * 2 * Math.PI) / 3) * 55} r={28} fill="#3a2a1a" />
            ))}
          </g>
        ))}
        <path d="M 120 1300 C 200 1250 340 1250 420 1300" stroke="#1a1a1a" strokeWidth={22} fill="none" />
        <Gena t={t} x={800} y={1790} s={1.0} costume="turtleneck" pose={[[0, 'stand'], [0.6, 'bow'], [1.6, 'present']]} emo={[[0, 'thoughtful'], [0.7, 'pleased']]} talk now={now} headTurn={-0.4} lookX={-0.6} />
      </Cam>
    </Frame>
    <Grade warm={1} vignette={0.65} glow={{ x: 300, y: 600, r: 600, c: '#ffb347', o: 0.35 }} />
  </>
);

const s9: Shot['render'] = (t, _d, now) => (
  // музей: витрина «Ручной монтаж субтитров. XXI век»
  <>
    <Frame bg="#e9e4dc">
      <Cam t={t} z={kf(t, [[0, 1.0], [3.6, 1.2]])} x={kf(t, [[0, 500], [3.6, 600]])} y={1000}>
        <rect x={-300} y={-300} width={1700} height={2600} fill="#ece6dc" />
        <rect x={-300} y={1500} width={1700} height={900} fill="#cfc6b8" />
        <Rays x={300} y={-200} angle={10} c="#fff" o={0.25} />
        <g transform="translate(330 1000)">
          <rect x={-230} y={200} width={460} height={500} fill="#3a3a3a" stroke="#111" strokeWidth={6} />
          <rect x={-250} y={-330} width={500} height={530} fill="#bfe8f5" opacity={0.25} stroke="#fff" strokeWidth={8} />
          <path d="M -200 -300 L -120 -300 L -230 -100 Z" fill="#fff" opacity={0.35} />
          <g transform="translate(0 30) scale(0.42)">
            <TimelineUI x={-440} y={-260} w={880} h={520} t={t} cursorX={0.4} />
          </g>
          <rect x={-200} y={240} width={400} height={120} rx={8} fill="#f6f1e7" stroke="#111" strokeWidth={4} />
          <Label x={0} y={290} text="Ручной монтаж" size={34} c="#111" />
          <Label x={0} y={336} text="субтитров · XXI век" size={28} c="#555" weight={600} />
        </g>
        <path d="M 40 1560 L 620 1560" stroke="#C8232C" strokeWidth={8} />
        <Gena t={t} x={810} y={1780} s={1.1} costume="turtleneck" pose={[[0, 'point'], [1.6, 'shrug']]} emo={[[0, 'sarcastic'], [1.7, 'suspicious']]} talk now={now} headTurn={-0.25} flip />
      </Cam>
    </Frame>
    <Grade vignette={0.45} />
  </>
);

const s10 = (tl: Timeline): Shot['render'] => (t, d, now) => {
  const sw = wordAt(tl, 12, 'сервис');
  const lit = appear(now, sw - 0.15, 0.3);
  const doors = kf(now, [[ph(tl, 13), 0], [ph(tl, 13) + 0.7, 1]]);
  const bub = ease.back(kf(now, [[sw + 0.1, 0], [sw + 0.45, 1]], ease.lin));
  return (
    <>
      <Frame bg="#05060b">
        <Cam t={t} z={kf(t, [[0, 1.4], [d, 1.15]])} x={540} y={1060}>
          <Stage
            t={now}
            screen={
              <g>
                <rect x={-430} y={-300} width={860} height={500} fill="#fff6e0" opacity={doors * 0.9} />
                <path d={`M -430 -300 L ${-430 + (1 - doors) * 430} -300 L ${-430 + (1 - doors) * 430} 200 L -430 200 Z M 430 -300 L ${430 - (1 - doors) * 430} -300 L ${430 - (1 - doors) * 430} 200 L 430 200 Z`} fill="#1b2030" stroke="#3a4260" strokeWidth={4} />
                <g transform={`scale(${0.7 + 0.3 * lit})`} opacity={lit}>
                  <rect x={-300} y={-120} width={600} height={170} rx={85} fill="#C8232C" />
                  <Label x={0} y={0} text="СЕРВИС" size={96} c="#fff" />
                </g>
              </g>
            }
          />
          <path d={`M 120 260 L 960 260 L ${1300} 1640 L ${-220} 1640 Z`} fill="#fff6e0" opacity={doors * 0.12} />
          <Gena t={t} x={540} y={1760} s={1.05} costume="turtleneck" pose={[[0, 'present'], [ph(tl, 13) - (now - t), 'welcome']]} emo={[[0, 'confident'], [1, 'pleased']]} talk now={now} />
        </Cam>
        <CommentBubble x={540} y={1215} k={bub} s={0.72} />
      </Frame>
      <Grade vignette={0.7} glow={{ x: 540, y: 640, r: 800, c: '#fff1d0', o: 0.2 + doors * 0.35 }} />
    </>
  );
};

export const R2: ReelDef = {
  accent: ['сервис'],
  cover: { at: 2.3, title: ['ПОЧЕМУ', 'МОНТАЖЁРАМ', 'НЕЧЕГО ЕСТЬ?'] },
  shots: (tl) => [
    { at: 0, render: s1(tl), cap: 'low' },
    { at: ph(tl, 1) - 0.1, tr: 'zoom', render: s2(tl), cap: 'low' },
    { at: ph(tl, 3) - 0.15, tr: 'flash', render: s3, cap: 'low' },
    { at: ph(tl, 4) - 0.05, tr: 'fade', render: s4, cap: 'low' },
    { at: ph(tl, 5) - 0.05, tr: 'whip', render: s5, cap: 'low' },
    { at: ph(tl, 6) - 0.1, tr: 'glitch', render: s6, cap: 'low' },
    { at: ph(tl, 7) - 0.2, tr: 'zoom', render: s7(tl), cap: 'high' },
    { at: ph(tl, 9) - 0.2, tr: 'fade', render: s8, cap: 'low' },
    { at: ph(tl, 10) - 0.1, tr: 'whip', render: s9, cap: 'low' },
    { at: ph(tl, 12) - 0.25, tr: 'flash', render: s10(tl), cap: 'low' },
  ],
};

export const _r2 = { ln, lt, P };
