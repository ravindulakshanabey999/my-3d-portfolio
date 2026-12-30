'use client';

// --- ARSENAL STARS ---
// The skills section: a figure made of stars, with a galaxy turning behind it.
//
//   - the figure comes from public/stars/portrait.bin (built from a photo by
//     scripts/build-star-portrait.py): fill stars that follow the light in the
//     photo, an outline, a few hundred bright stars, loose dust where the
//     figure fades out at the bottom, and thin constellation lines
//   - the galaxy is made here in code: two spiral arms and a bright core,
//     dimmed where the figure stands so the figure stays readable
//   - the skill titles and texts are ordinary HTML in the site font
//
// When the section scrolls into view the stars fly out of the galaxy and
// settle into the figure. After that they twinkle, the galaxy keeps turning,
// and stars near the cursor are pushed aside.

import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

export type Skill = { title: string; desc: string };

const POINTS_DESKTOP = 34000;
const POINTS_MOBILE = 17000;
const GALAXY_STARS = 9000;
const GALAXY_STARS_MOBILE = 4200;
const SKY_STARS = 420;
const INTRO_SECONDS = 2.8;

// Point kinds, used by the shader for size and colour.
// From the file: 0 fill, 1 outline, 2 bright star, 3 dust. Made here: 4 galaxy, 5 sky.
const K_GALAXY = 4, K_SKY = 5;

// Small seeded random generator, so the galaxy looks the same on every visit
function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type StarData = {
  count: number;
  /** x, y (0..1 across the portrait box), brightness, light in the photo, kind: five numbers per star */
  stars: Uint16Array;
  /** x1, y1, x2, y2 per line, same 0..1 box */
  lines: Uint16Array;
  mask: { w: number; h: number; data: Uint8Array };
};

/** The file keeps y over this much of the picture height, which leaves room under the figure for the dust. */
const Y_SPAN = 1.12;

async function loadStars(maxPoints: number): Promise<StarData> {
  const res = await fetch('/stars/portrait.bin');
  if (!res.ok) throw new Error(`star data: ${res.status}`);
  const buf = await res.arrayBuffer();
  if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'STR1') throw new Error('star data: bad header');
  const head = new DataView(buf, 0, 20);
  const total = head.getUint32(4, true);
  const lineCount = head.getUint32(12, true);
  const w = head.getUint16(16, true), h = head.getUint16(18, true);
  const count = Math.min(total, maxPoints);
  const stars = new Uint16Array(buf, 20, count * 5);
  const lines = new Uint16Array(buf, 20 + total * 10, lineCount * 4);
  const data = new Uint8Array(buf, 20 + total * 10 + lineCount * 8, w * h);
  return { count, stars, lines, mask: { w, h, data } };
}

const vertexShader = /* glsl */ `
  attribute vec2 aA;      // figure: place in the portrait box (0..1). galaxy: radius and angle. sky: place on the canvas (0..1)
  attribute vec4 aB;      // brightness, light, random seed, kind
  uniform float uTime;
  uniform float uIntro;   // 0 = stars still in the galaxy, 1 = figure complete
  uniform float uPixelRatio;
  uniform vec2 uSize;     // canvas size in px
  uniform vec4 uBox;      // portrait box on the canvas: x, y, width, height in px
  uniform vec2 uPointer;  // cursor on the canvas in px
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying vec2 vMaskUv;

  const vec3 VIOLET = vec3(0.56, 0.36, 1.0);
  const vec3 CYAN = vec3(0.24, 0.86, 1.0);
  const vec3 WHITE = vec3(1.0, 0.98, 0.94);

  vec2 galaxyCentre() { return uBox.xy + uBox.zw * vec2(0.5, 0.27); }

  // A point of the tilted, turning disc. r is 0..1, a is the angle.
  vec2 onDisc(float r, float a) {
    float R = uBox.z * 1.4;
    vec2 p = vec2(cos(a), sin(a) * 0.42) * r * R;
    float tilt = -0.38;
    return galaxyCentre() + vec2(p.x * cos(tilt) - p.y * sin(tilt), p.x * sin(tilt) + p.y * cos(tilt));
  }

  void main() {
    float mag = aB.x, light = aB.y, seed = aB.z, kind = aB.w;
    vKind = kind;
    vec2 px;
    float size;
    float twinkle = 0.74 + 0.26 * sin(uTime * (0.5 + 2.2 * seed) + seed * 43.0);

    if (kind > 4.5) {
      // sky: a few faint stars over the whole section
      px = aA * uSize;
      size = 1.0 + 1.6 * mag;
      vColor = mix(VIOLET, WHITE, seed);
      vAlpha = 0.8 * mag * twinkle * uIntro;
    } else if (kind > 3.5) {
      // galaxy: inner stars turn faster than outer ones
      float r = aA.x;
      px = onDisc(r, aA.y + uTime * 0.05 / (0.22 + r));
      size = 1.8 + 3.4 * mag;
      vColor = mix(mix(WHITE, CYAN, smoothstep(0.02, 0.28, r)), VIOLET, smoothstep(0.45, 1.0, r));
      vAlpha = (0.5 + 0.5 * mag) * (1.0 - 0.35 * r) * twinkle * smoothstep(0.0, 0.35, uIntro);
    } else {
      // figure: each star leaves the galaxy at its own moment and settles in its place
      vec2 target = uBox.xy + aA * uBox.zw;
      float start = 0.55 * fract(seed * 7.31);
      float e = clamp((uIntro - start) / (1.0 - start), 0.0, 1.0);
      e = 1.0 - pow(1.0 - e, 3.0);
      float a0 = seed * 6.2832 * 3.0;
      vec2 from = onDisc(0.08 + 0.9 * fract(seed * 3.17), a0 + (1.0 - e) * 2.6);
      px = mix(from, target, e);
      // a slow breath, so the figure is never quite still
      px += (1.2 + 2.0 * step(2.5, kind)) * vec2(sin(uTime * 0.6 + seed * 31.0), cos(uTime * 0.5 + seed * 17.0));
      // stars near the cursor move out of its way
      vec2 away = px - uPointer;
      float d = length(away);
      px += normalize(away + 0.0001) * 28.0 * smoothstep(110.0, 0.0, d) * e;

      vec3 c = mix(VIOLET, CYAN, smoothstep(0.12, 0.55, light));
      c = mix(c, WHITE, smoothstep(0.6, 0.95, light));
      c = mix(c, VIOLET, 0.45 * smoothstep(0.55, 1.0, aA.y));   // cooler towards the feet
      if (kind > 2.5) {            // dust
        size = 1.4 + 1.8 * mag; vColor = mix(c, VIOLET, 0.5); vAlpha = 0.75 * mag * twinkle;
      } else if (kind > 1.5) {     // bright star, with a small cross of light
        size = 9.0 + 7.0 * fract(seed * 5.7); vColor = mix(c, WHITE, 0.6);
        vAlpha = (0.6 + 0.4 * sin(uTime * (0.8 + 1.6 * seed) + seed * 19.0)) * e;
      } else if (kind > 0.5) {     // outline
        size = 3.0; vColor = mix(c, WHITE, 0.45); vAlpha = (0.35 + 0.65 * mag) * twinkle;
      } else {                     // fill
        size = 1.5 + 2.6 * mag; vColor = c; vAlpha = (0.42 + 0.58 * mag) * twinkle;
      }
      vAlpha *= 0.35 + 0.65 * e;
    }

    vMaskUv = (px - uBox.xy) / uBox.zw * vec2(1.0, ${Y_SPAN.toFixed(2)});
    gl_Position = vec4(px.x / uSize.x * 2.0 - 1.0, 1.0 - px.y / uSize.y * 2.0, 0.0, 1.0);
    gl_PointSize = size * uPixelRatio;
  }
`;

const fragmentShader = /* glsl */ `
  precision mediump float;
  uniform sampler2D uMask;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying vec2 vMaskUv;

  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float d = length(uv);
    if (d > 1.0) discard;
    float a = exp(-d * d * 5.0);
    if (vKind > 1.5 && vKind < 2.5) {
      // bright stars: a tight core and a thin cross
      float cross = exp(-abs(uv.x) * 22.0) * exp(-abs(uv.y) * 3.2) + exp(-abs(uv.y) * 22.0) * exp(-abs(uv.x) * 3.2);
      a = exp(-d * d * 26.0) + 0.75 * cross;
    }
    float alpha = a * vAlpha;
    if (vKind > 3.5) {
      // galaxy and sky stay dim where the figure stands
      float inside = (vMaskUv.x > 0.0 && vMaskUv.x < 1.0 && vMaskUv.y > 0.0 && vMaskUv.y < 1.0) ? texture2D(uMask, vMaskUv).r : 0.0;
      alpha *= 1.0 - 0.88 * inside;
    }
    gl_FragColor = vec4(vColor * alpha, alpha);
  }
`;

const lineVertexShader = /* glsl */ `
  attribute vec2 aA;
  attribute float aSeed;
  uniform float uTime;
  uniform float uIntro;
  uniform vec2 uSize;
  uniform vec4 uBox;
  varying float vAlpha;
  void main() {
    vec2 px = uBox.xy + aA * uBox.zw;
    vAlpha = 0.42 * smoothstep(0.8, 1.0, uIntro) * (0.65 + 0.35 * sin(uTime * 0.7 + aSeed * 40.0));
    gl_Position = vec4(px.x / uSize.x * 2.0 - 1.0, 1.0 - px.y / uSize.y * 2.0, 0.0, 1.0);
  }
`;

const lineFragmentShader = /* glsl */ `
  precision mediump float;
  varying float vAlpha;
  void main() { gl_FragColor = vec4(vec3(0.45, 0.8, 1.0) * vAlpha, vAlpha); }
`;

type Box = { x: number; y: number; w: number; h: number };

function Scene({ data, box, mobile, reducedMotion, running, pointer }: {
  data: StarData; box: Box; mobile: boolean; reducedMotion: boolean; running: boolean;
  pointer: React.MutableRefObject<{ x: number; y: number; inside: boolean }>;
}) {
  const size = useThree((s) => s.size);
  const started = useRef<number | null>(null);

  const { points, lines, uniforms } = useMemo(() => {
    const rng = makeRng(20261230);
    const galaxy = mobile ? GALAXY_STARS_MOBILE : GALAXY_STARS;
    const n = data.count + galaxy + SKY_STARS;
    const aA = new Float32Array(n * 2), aB = new Float32Array(n * 4);
    for (let i = 0; i < data.count; i++) {
      aA[i * 2] = data.stars[i * 5] / 65535;
      aA[i * 2 + 1] = data.stars[i * 5 + 1] / 65535;
      aB[i * 4] = data.stars[i * 5 + 2] / 65535;
      aB[i * 4 + 1] = data.stars[i * 5 + 3] / 65535;
      aB[i * 4 + 2] = rng();
      aB[i * 4 + 3] = data.stars[i * 5 + 4];
    }
    for (let k = 0; k < galaxy; k++) {
      const i = data.count + k;
      const core = k < galaxy * 0.14;
      // two arms that wind outwards, wider and thinner towards the edge, plus a dense core
      const r = core ? 0.16 * Math.pow(rng(), 1.6) : 0.1 + 0.9 * Math.pow(rng(), 0.75);
      const spread = (rng() + rng() + rng() - 1.5) * (core ? 6.3 : 0.32 + 0.4 * r);
      aA[i * 2] = r;
      aA[i * 2 + 1] = (k % 2) * Math.PI + r * 6.6 + spread;
      aB[i * 4] = core ? 0.6 + 0.4 * rng() : 0.25 + 0.75 * Math.pow(rng(), 2.2);
      aB[i * 4 + 2] = rng();
      aB[i * 4 + 3] = K_GALAXY;
    }
    for (let k = 0; k < SKY_STARS; k++) {
      const i = data.count + galaxy + k;
      aA[i * 2] = rng(); aA[i * 2 + 1] = rng();
      aB[i * 4] = Math.pow(rng(), 2.5); aB[i * 4 + 2] = rng(); aB[i * 4 + 3] = K_SKY;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    pg.setAttribute('aA', new THREE.BufferAttribute(aA, 2));
    pg.setAttribute('aB', new THREE.BufferAttribute(aB, 4));

    const m = data.lines.length / 4;
    const la = new Float32Array(m * 4), ls = new Float32Array(m * 2);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < 4; j++) la[i * 4 + j] = data.lines[i * 4 + j] / 65535;
      ls[i * 2] = ls[i * 2 + 1] = rng();
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m * 6), 3));
    lg.setAttribute('aA', new THREE.BufferAttribute(la, 2));
    lg.setAttribute('aSeed', new THREE.BufferAttribute(ls, 1));

    const mask = new THREE.DataTexture(data.mask.data, data.mask.w, data.mask.h, THREE.RedFormat);
    mask.minFilter = mask.magFilter = THREE.LinearFilter;
    mask.needsUpdate = true;

    const uniforms = {
      uTime: { value: 0 },
      uIntro: { value: 0 },
      uPixelRatio: { value: 1 },
      uSize: { value: new THREE.Vector2(1, 1) },
      uBox: { value: new THREE.Vector4(0, 0, 1, 1) },
      uPointer: { value: new THREE.Vector2(-9999, -9999) },
      uMask: { value: mask },
    };
    return { points: pg, lines: lg, uniforms };
  }, [data, mobile]);

  useEffect(() => () => { points.dispose(); lines.dispose(); uniforms.uMask.value.dispose(); }, [points, lines, uniforms]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (running && started.current === null) started.current = t;
    const intro = reducedMotion ? 1 : started.current === null ? 0 : Math.min(1, (t - started.current) / INTRO_SECONDS);
    uniforms.uTime.value = reducedMotion ? 0 : t;
    uniforms.uIntro.value = intro;
    uniforms.uPixelRatio.value = state.gl.getPixelRatio();
    uniforms.uSize.value.set(size.width, size.height);
    uniforms.uBox.value.set(box.x, box.y, box.w, box.h);
    const p = pointer.current;
    uniforms.uPointer.value.set(p.inside ? p.x : -9999, p.inside ? p.y : -9999);
  });

  return (
    <>
      <lineSegments geometry={lines} frustumCulled={false}>
        <shaderMaterial vertexShader={lineVertexShader} fragmentShader={lineFragmentShader} uniforms={uniforms}
          transparent depthTest={false} depthWrite={false} blending={THREE.AdditiveBlending} />
      </lineSegments>
      <points geometry={points} frustumCulled={false}>
        <shaderMaterial vertexShader={vertexShader} fragmentShader={fragmentShader} uniforms={uniforms}
          transparent depthTest={false} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>
    </>
  );
}

export default function ArsenalStars({ skills }: { skills: Skill[] }) {
  const root = useRef<HTMLDivElement>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const portraitBox = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: -9999, y: -9999, inside: false });

  const [data, setData] = useState<(StarData & { reducedMotion: boolean; mobile: boolean }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [visible, setVisible] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mobile = window.innerWidth < 768;
    let alive = true;
    loadStars(mobile ? POINTS_MOBILE : POINTS_DESKTOP)
      .then((d) => alive && setData({ ...d, reducedMotion, mobile }))
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, []);

  // Where the portrait box sits on the canvas; measured again whenever the page reflows
  useLayoutEffect(() => {
    if (!root.current) return;
    let timer = 0;
    const measure = () => {
      if (!canvasBox.current || !portraitBox.current) return;
      const c = canvasBox.current.getBoundingClientRect(), p = portraitBox.current.getBoundingClientRect();
      setBox({ x: p.left - c.left, y: p.top - c.top, w: p.width, h: p.height });
    };
    const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(measure, 120); };
    measure();
    const ro = new ResizeObserver(schedule);
    ro.observe(root.current);
    return () => { ro.disconnect(); window.clearTimeout(timer); };
  }, [data]);

  // Start when the section comes into view; stop drawing when it leaves
  useEffect(() => {
    if (!root.current) return;
    const io = new IntersectionObserver(([e]) => {
      setVisible(e.isIntersecting);
      if (e.isIntersecting) setRunning(true);
    }, { threshold: 0.2 });
    io.observe(root.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!canvasBox.current) return;
      const r = canvasBox.current.getBoundingClientRect();
      pointer.current.x = e.clientX - r.left;
      pointer.current.y = e.clientY - r.top;
      pointer.current.inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    };
    const onLeave = () => { pointer.current.inside = false; };
    window.addEventListener('pointermove', onMove);
    document.addEventListener('pointerleave', onLeave);
    return () => { window.removeEventListener('pointermove', onMove); document.removeEventListener('pointerleave', onLeave); };
  }, []);

  const drawn = !!(data && !failed);
  const revealed = failed || running;

  return (
    <div ref={root} className="relative">
      {/* The canvas is bigger than the content, so the galaxy and the dust can run past the edges */}
      <div ref={canvasBox} className="absolute -inset-8 md:-inset-16 pointer-events-none" aria-hidden>
        {drawn && box && (
          <Canvas
            dpr={[1, 2]}
            frameloop={visible ? 'always' : 'never'}
            gl={{ alpha: true, antialias: false }}
            onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
          >
            <Scene data={data!} box={box} mobile={data!.mobile} reducedMotion={data!.reducedMotion} running={running} pointer={pointer} />
          </Canvas>
        )}
      </div>

      <div className="relative grid grid-cols-1 md:grid-cols-[auto_1fr] gap-10 md:gap-24 items-center">
        <div ref={portraitBox} role="img" aria-label="Ravindu Lakshan, drawn as a figure made of stars in front of a galaxy" className="relative w-[13.5rem] h-[26.3rem] md:w-[18rem] md:h-[35rem] mx-auto">
          {/* A soft glow where the galaxy turns; plain CSS, so it costs nothing per frame */}
          {!failed && (
            <div
              aria-hidden
              className={`absolute left-1/2 top-[27%] w-[230%] h-[62%] -translate-x-1/2 -translate-y-1/2 -rotate-[22deg] rounded-[50%] blur-2xl pointer-events-none transition-opacity duration-[2500ms] ${revealed ? 'opacity-100' : 'opacity-0'}`}
              style={{ background: 'radial-gradient(closest-side, rgba(120,225,255,0.20), rgba(124,92,255,0.14) 45%, rgba(124,92,255,0) 100%)' }}
            />
          )}
          {failed && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/images/me.jpg" alt="Ravindu Lakshan" className="w-full h-full object-cover rounded-3xl" />
          )}
        </div>
        <ul className="space-y-10 md:space-y-14 md:pl-10">
          {skills.map((s, i) => (
            <li
              key={s.title}
              className={`transition-all duration-1000 ${revealed ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
              // Each skill appears as the figure comes together
              style={{ transitionDelay: `${revealed && !failed ? INTRO_SECONDS * 1000 * (0.45 + i * 0.14) : 0}ms` }}
            >
              <h3 className="text-3xl md:text-4xl font-black tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-cyan-300 to-purple-400">
                {s.title}
              </h3>
              <p className="mt-3 text-gray-300 text-lg max-w-md">{s.desc}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
