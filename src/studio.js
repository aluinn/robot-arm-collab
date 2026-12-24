// The set around the arm: reflections, dot-grid floor, work mat, block faces and the x-ray shader.
// Everything is generated at start-up, there are no image files.
import * as THREE from 'three';
import { PALETTE } from './config.js';

const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const css = (hex, a = 1) => `rgba(${hex >> 16}, ${(hex >> 8) & 255}, ${hex & 255}, ${a})`;

function canvas2d(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d') };
}

function canvasTexture(c, anisotropy = 4) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

/* ---------- lighting environment ---------- */

/** A black room with a few softboxes, for long clean reflections on glass and steel. */
export function studioEnvironment(renderer) {
  const room = new THREE.Scene();
  const add = (color, power, w, h, x, y, z) => {
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    mat.color.multiplyScalar(power);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  add(0xffffff, 5, 8, 5, 1, 10, 2);          // overhead
  add(0xffc79a, 4, 2, 9, 10, 3.5, 4);        // warm strip, right
  add(0x6fb4ff, 6, 2.5, 9, -10, 3, 2);       // blue strip, left
  add(0xffffff, 3, 9, 1.4, 0, 4, -11);       // rim, behind
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(room, 0.03).texture;
  pmrem.dispose();
  room.traverse((o) => {
    // @ts-expect-error untyped JS (checkJs): ad-hoc property
    if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
  });
  return tex;
}

/* ---------- floor ---------- */

/** Near-black floor with a dot every 10 cm that dissolves into the fog. */
export function makeFloor() {
  const { c, g } = canvas2d(128, 128);
  g.fillStyle = css(PALETTE.floor);
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = css(PALETTE.floorDot);
  g.beginPath(); g.arc(64, 64, 4.5, 0, Math.PI * 2); g.fill();
  const map = canvasTexture(c, 8);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(400, 400);     // 40 m across
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(20, 64),
    new THREE.MeshStandardMaterial({ map, roughness: 0.9, metalness: 0, envMapIntensity: 0.25 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  return floor;
}

const MAT_R = 1.12;    // metres

/** Projected work mat around the base: true-scale rings every 10 cm and a degree scale. */
export function makeWorkMat() {
  const S = 2048, C = S / 2, px = C / MAT_R;    // pixels per metre
  const { c, g } = canvas2d(S, S);
  const ink = (a) => css(PALETTE.ice, a);
  const circle = (r) => { g.beginPath(); g.arc(C, C, r * px, 0, Math.PI * 2); };

  for (let i = 3; i <= 10; i++) {
    circle(i / 10);
    g.lineWidth = i % 5 === 0 ? 3 : 1.6;
    g.strokeStyle = ink(i % 5 === 0 ? 0.42 : 0.15);
    g.stroke();
  }
  circle(1.1); g.lineWidth = 3; g.strokeStyle = ink(0.5); g.stroke();

  const ray = (deg, r0, r1) => {
    const a = deg * Math.PI / 180, s = Math.sin(a), k = Math.cos(a);   // 0 deg = in front of the arm (+z)
    g.beginPath(); g.moveTo(C + s * r0 * px, C + k * r0 * px); g.lineTo(C + s * r1 * px, C + k * r1 * px); g.stroke();
  };
  for (let d = 0; d < 360; d += 30) { g.lineWidth = 1.6; g.strokeStyle = ink(0.12); ray(d, 0.3, 1.0); }
  for (let d = 0; d < 360; d += 3) {
    const major = d % 30 === 0;
    g.lineWidth = major ? 5 : 2;
    g.strokeStyle = ink(major ? 0.95 : 0.35);
    ray(d, major ? 1.045 : 1.07, 1.1);
  }

  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = ink(0.8);
  g.font = `500 25px ${MONO}`;
  for (let d = -150; d <= 180; d += 30) {
    const a = d * Math.PI / 180;
    g.save();
    g.translate(C + Math.sin(a) * 1.02 * px, C + Math.cos(a) * 1.02 * px);
    g.rotate(-a);
    g.fillText(String(d), 0, 0);
    g.restore();
  }
  g.font = `500 19px ${MONO}`;
  g.textAlign = 'left';
  g.fillStyle = ink(0.5);
  for (let i = 4; i <= 9; i++) g.fillText(`${i * 10}`, C + 8, C + i * px / 10 - 14);

  // accent tick straight ahead
  g.fillStyle = css(PALETTE.accent);
  g.beginPath(); g.moveTo(C, C + 1.05 * px); g.lineTo(C - 15, C + 1.09 * px); g.lineTo(C + 15, C + 1.09 * px); g.fill();

  const mat = new THREE.Mesh(
    new THREE.CircleGeometry(MAT_R, 96),
    new THREE.MeshBasicMaterial({ map: canvasTexture(c, 8), transparent: true, opacity: 0.42, depthWrite: false })
  );
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = 0.0007;
  return mat;
}

/* ---------- blocks ---------- */

/** One glowing face of a holographic block: frame, inner frames, corner ticks and lettering. */
export function blockFace(label, sub, heightRatio) {
  const W = 256, H = Math.round(256 * heightRatio), { c, g } = canvas2d(W, H);
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const glow = g.createLinearGradient(0, 0, 0, H);
  glow.addColorStop(0, 'rgba(255,255,255,0.04)');
  glow.addColorStop(1, 'rgba(255,255,255,0.14)');
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 4; i++) {
    const m = 14 + i * 17;
    g.lineWidth = i ? 1 : 2;
    g.strokeStyle = `rgba(255,255,255,${i ? 0.3 - i * 0.06 : 0.95})`;
    g.strokeRect(m, m, W - 2 * m, H - 2 * m);
  }
  g.fillStyle = '#fff';
  for (const x of [25, W - 31]) for (const y of [25, H - 31]) g.fillRect(x, y, 6, 6);
  g.font = `500 34px ${MONO}`;
  g.fillText(label, 34, 64);
  g.font = `500 18px ${MONO}`;
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.fillText(sub, 34, H - 36);
  return canvasTexture(c);
}

/* ---------- x-ray look of the arm ---------- */

// Heat-like ramp by world height: warm at the base, ice, then blue at the top.
const RAMP = `
  vec3 ramp(float y) {
    vec3 c = mix(vec3(0.95, 0.42, 0.16), vec3(0.74, 0.86, 0.95), smoothstep(0.0, 0.22, y));
    c = mix(c, vec3(0.30, 0.58, 0.95), smoothstep(0.30, 0.68, y));
    return mix(c, vec3(0.12, 0.26, 0.92), smoothstep(0.68, 1.05, y));
  }`;

/** Translucent shell that lights up towards its silhouette. */
export function xrayMaterial(gain, opacity) {
  return new THREE.ShaderMaterial({
    transparent: true,
    uniforms: { gain: { value: gain }, opacity: { value: opacity } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying float vY;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * w;
        vY = w.y; vV = -mv.xyz; vN = normalMatrix * normal;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform float gain; uniform float opacity; varying vec3 vN; varying vec3 vV; varying float vY;
      ${RAMP}
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.6);
        float top = 0.5 + 0.5 * normalize(vN).y;
        vec3 c = ramp(vY) * gain * (0.035 + 0.06 * top + 0.8 * rim);
        gl_FragColor = vec4(c, clamp(opacity + 0.35 * rim, 0.0, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** Wireframe lines in the same colours. `behind` draws the faint lines seen through the shell. */
export function wireMaterial(behind) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying float vY;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vY = w.y; gl_Position = projectionMatrix * viewMatrix * w; gl_Position.z -= 0.0002 * gl_Position.w; }`,
    fragmentShader: `varying float vY;
      ${RAMP}
      void main() {
        gl_FragColor = vec4(mix(ramp(vY), vec3(0.85, 0.93, 1.0), 0.45), ${behind ? '0.05' : '0.2'});
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** Line grid of a surface of revolution, from the same profile points as the LatheGeometry. */
export function latheWire(points, meridians = 48) {
  const pos = [];
  const at = (p, i) => { const a = (i / meridians) * Math.PI * 2; pos.push(p[0] * Math.sin(a), p[1], p[0] * Math.cos(a)); };
  let last = null;
  points.forEach((p, k) => {
    const next = points[k + 1];
    if (next) for (let i = 0; i < meridians; i++) { at(p, i); at(next, i); }
    if (p[0] < 1e-4 || (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.006)) return;
    last = p;
    for (let i = 0; i < meridians; i++) { at(p, i); at(p, i + 1); }
  });
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
}

/** Line grid on the flat parts of a rounded box with corner radius r. */
export function boxWire(w, h, d, r, cell = 0.01) {
  const pos = [], size = [w, h, d], flat = size.map((s) => Math.max(0, s - 2 * r));
  for (let n = 0; n < 3; n++) {               // n: face normal, u/v: axes in the face
    const u = (n + 1) % 3, v = (n + 2) % 3;
    for (const s of [-0.5, 0.5]) for (const [a, b] of [[u, v], [v, u]]) {
      const count = Math.max(1, Math.round(flat[a] / cell));
      for (let i = 0; i <= count; i++) for (const e of [-0.5, 0.5]) {
        const p = [0, 0, 0];
        p[n] = s * size[n]; p[a] = (i / count - 0.5) * flat[a]; p[b] = e * flat[b];
        pos.push(p[0], p[1], p[2]);
      }
    }
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
}
