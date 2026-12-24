import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ARM, JOINTS, PALETTE } from './config.js';
import { xrayMaterial, wireMaterial, latheWire, boxWire } from './studio.js';

const { L1, L2, tcp: TCP, shoulderY } = ARM;
const TURRET_Y = ARM.baseHeight;           // yaw group origin (world y)
const SHOULDER_LOCAL_Y = shoulderY - TURRET_Y;
const FINGER_W = 0.018;
const FINGER_LEN = 0.13;
const FINGER_Y = 0.215;                    // finger centre along tool axis
const PALM_Y = 0.13;

export const FINGER_HALF = { x: FINGER_W / 2, y: FINGER_LEN / 2, z: 0.025 };
export const PALM_HALF = { x: 0.1, y: 0.02, z: 0.0375 };

// Vertical drop of the lowest fingertip corner below the TCP for a tool tilt of `ad` radians,
// given roll and finger half-gap. Tilting swings the (open) fingers about the wrist, and how
// much depends on whether the finger axis lies in the tilt plane (roll = 90deg) or across it.
const tipDrop = (ad, roll, gap) =>
  0.035 * Math.cos(ad) + ((gap + 0.018) * Math.abs(Math.sin(roll)) + 0.026 * Math.abs(Math.cos(roll))) * Math.sin(ad);
const FLOOR_MARGIN = 0.0005;
const TILT_STEP = 0.01;
const MAX_TILT_STEPS = 50; // up to 0.5 rad of tool tilt
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/* ---------- geometry helpers ---------- */

function lathe(points, seg = 64) {
  const g = new THREE.LatheGeometry(points.map((p) => new THREE.Vector2(p[0], p[1])), seg);
  g.userData.wire = latheWire(points);
  return g;
}

function roundedBox(w, h, d, seg, r) {
  const g = new RoundedBoxGeometry(w, h, d, seg, r);
  g.userData.wire = boxWire(w, h, d, r);
  return g;
}

// Cylinder along Y centred on origin with rounded edges.
function roundedCyl(r, h, b, seg = 64) {
  b = Math.min(b, r * 0.9, h * 0.45);
  const pts = [[0, -h / 2]];
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * (Math.PI / 2);
    pts.push([r - b + b * Math.cos(a), -h / 2 + b + b * Math.sin(a)]);
  }
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * (Math.PI / 2);
    pts.push([r - b + b * Math.cos(a), h / 2 - b + b * Math.sin(a)]);
  }
  pts.push([0, h / 2]);
  return lathe(pts, seg);
}

// Tapered link from y=0 to y=len, soft shoulders, slight belly.
function taperedLink(len, r0, r1, seg = 64) {
  const pts = [[0, 0.002]];
  const n = 28;
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const y = 0.008 + s * (len - 0.016);
    const r = (r0 + (r1 - r0) * s) * (1 + 0.07 * Math.sin(Math.PI * s));
    pts.push([r, y]);
  }
  pts.push([0, len - 0.002]);
  return lathe(pts, seg);
}

// Fine horizontal grip ridges for the rubber pads (bump map only).
function ridgeTexture() {
  const c = document.createElement('canvas');
  c.width = 16; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#9a9a9a';
  g.fillRect(0, 0, 16, 128);
  for (let i = 0; i < 16; i++) {
    const y = 4 + i * 7.6;
    const grad = g.createLinearGradient(0, y - 2.5, 0, y + 2.5);
    grad.addColorStop(0, '#9a9a9a'); grad.addColorStop(0.5, '#2a2a2a'); grad.addColorStop(1, '#9a9a9a');
    g.fillStyle = grad;
    g.fillRect(0, y - 2.5, 16, 5);
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

// The outline of taperedLink between two heights, slightly proud of the surface, for seams and decals.
function linkRadius(len, r0, r1, y) {
  const s = clamp((y - 0.008) / (len - 0.016), 0, 1);
  return (r0 + (r1 - r0) * s) * (1 + 0.07 * Math.sin(Math.PI * s));
}

// Lettering for the upper arm, drawn along the link (canvas up = towards the elbow).
function labelTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 1024;
  const g = c.getContext('2d');
  g.translate(128, 1000);
  g.rotate(-Math.PI / 2);
  g.textBaseline = 'middle';
  g.fillStyle = '#ff7a30';
  g.fillRect(0, -62, 12, 124);
  g.fillStyle = '#ffffff';
  g.font = '700 132px "Helvetica Neue", Arial, sans-serif';
  g.fillText('RA-5', 44, -14);
  g.font = '500 34px "Helvetica Neue", Arial, sans-serif';
  g.fillText('FIVE-AXIS SIMULATOR', 50, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const BREATH = [
  { a: 0.0015, f: 0.29, p: 0.0 },   // base yaw
  { a: 0.0025, f: 0.23, p: 1.7 },   // shoulder
  { a: 0.0040, f: 0.37, p: 3.1 },   // elbow
  { a: 0.0050, f: 0.31, p: 4.6 },   // wrist
];
const TAU = Math.PI * 2;
const ZERO4 = new Float64Array(4);

export class Arm {
  constructor() {
    this.group = new THREE.Group();
    this.mats = {
      white: xrayMaterial(1, 0.62),        // shells
      graphite: xrayMaterial(0.6, 0.82),   // joint housings
      wire: wireMaterial(false),
      wireBehind: wireMaterial(true),
      core: new THREE.MeshBasicMaterial({ color: 0x8a4a26 }),   // drives and shafts seen through the shells
      shaft: new THREE.MeshBasicMaterial({ color: 0x2f527c }),
      steel: new THREE.MeshStandardMaterial({ color: PALETTE.steel, roughness: 0.35, metalness: 0.9 }),
      seam: new THREE.MeshBasicMaterial({ color: 0x66717f }),
      rubber: new THREE.MeshStandardMaterial({ color: PALETTE.rubber, roughness: 0.92, metalness: 0, bumpMap: ridgeTexture(), bumpScale: 1.5 }),
      accent: new THREE.MeshStandardMaterial({
        color: PALETTE.accent, roughness: 0.4, metalness: 0.1,
        emissive: PALETTE.accent, emissiveIntensity: 0.7,
      }),
      // light ring in the base, coloured by setStatus()
      status: new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.4, emissive: PALETTE.accent, emissiveIntensity: 1.2 }),
    };
    this._status = new THREE.Color(PALETTE.accent);
    this._build();

    this.q = JOINTS.map((j) => ({ v: j.start, vel: 0, t: j.start }));
    this.grip = { v: ARM.fingerHalfTravel, vel: 0, t: ARM.fingerHalfTravel, min: 0 };
    this.mode = 'cartesian';
    this.fine = false;
    this.precise = false;    // set by Auto-Build: no idle sway while placing
    this.clock = 0;          // sim time, drives the idle breathing
    this.breathF = 1;        // breathing amount (fades out while working near blocks)
    this.breathT = 1;
    this._b = new Float64Array(4);
    this._pose = new THREE.Vector3();
    this._probe = new THREE.Vector3();
    this.target = { pos: new THREE.Vector3(0.0, 0.3, 0.5), yaw: 0 };
    this._lastValid = { pos: this.target.pos.clone() };

    const q = this.solveIK(this.target.pos, this.target.yaw, 0);
    q.forEach((v, i) => { this.q[i].v = this.q[i].t = v; });
    this._apply();
    this.group.updateMatrixWorld(true);
  }

  /* ---------- model ---------- */

  _build() {
    const { white, graphite, rubber, accent, steel, seam, status, core, shaft, wire, wireBehind } = this.mats;
    const add = (parent, geo, mat, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      parent.add(m);
      // x-ray order: lines behind, then the shell, then the lines in front
      const w = geo.userData.wire;
      if (w && (mat === white || mat === graphite)) {
        m.renderOrder = 2;
        const back = new THREE.LineSegments(w, wireBehind), front = new THREE.LineSegments(w, wire);
        back.renderOrder = 1; front.renderOrder = 3;
        m.add(back, front);
      }
      return m;
    };
    const alongX = (g) => { g.rotateZ(Math.PI / 2); if (g.userData.wire) g.userData.wire.rotateZ(Math.PI / 2); return g; };
    const ring = (parent, r, tube, mat, x, y, z, axis) => {
      const t = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 16, 72), mat);
      if (axis === 'x') t.rotation.y = Math.PI / 2;
      else t.rotation.x = Math.PI / 2;
      t.position.set(x, y, z);
      parent.add(t);
    };

    // Circle of hex bolts whose heads point along `axis`.
    const bolts = (parent, n, R, r, h, axis, x, y, z) => {
      const geo = new THREE.CylinderGeometry(r * 0.92, r, h, 6);
      if (axis === 'x') geo.rotateZ(-Math.PI / 2 * (Math.sign(x) || 1));
      const mesh = new THREE.InstancedMesh(geo, steel, n);
      const m = new THREE.Matrix4();
      for (let i = 0; i < n; i++) {
        const a = ((i + 0.5) / n) * Math.PI * 2, u = Math.cos(a) * R, v = Math.sin(a) * R;
        mesh.setMatrixAt(i, axis === 'x' ? m.makeTranslation(0, u, v) : m.makeTranslation(u, 0, v));
      }
      mesh.position.set(x, y, z);
      parent.add(mesh);
    };
    // Panel line around a tapered link.
    const seamOn = (parent, len, r0, r1, y) => ring(parent, linkRadius(len, r0, r1, y), 0.0011, seam, 0, y, 0, 'y');
    // Hose along the back of a link, held by clips and plugged into the joints at both ends.
    const hose = (parent, len, r0, r1, from, to) => {
      const off = (y) => -linkRadius(len, r0, r1, y) - 0.0075;
      const pts = [new THREE.Vector3(0, from - 0.045, off(from) + 0.05)];
      for (let i = 0; i <= 6; i++) { const y = from + (to - from) * i / 6; pts.push(new THREE.Vector3(0, y, off(y))); }
      pts.push(new THREE.Vector3(0, to + 0.045, off(to) + 0.05));
      add(parent, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.0065, 12), seam);
      for (const f of [0.12, 0.88]) {
        const y = from + (to - from) * f;
        add(parent, roundedBox(0.026, 0.014, 0.02, 3, 0.004), graphite, 0, y, off(y) + 0.001);
      }
    };

    // Static base
    const base = new THREE.Group();
    this.group.add(base);
    add(base, roundedCyl(0.215, 0.03, 0.012), graphite, 0, 0.015, 0);
    add(base, lathe([[0, 0.03], [0.185, 0.03], [0.19, 0.04], [0.17, 0.065], [0.14, TURRET_Y - 0.01], [0.135, TURRET_Y], [0, TURRET_Y]]), white);
    ring(base, 0.1815, 0.0045, status, 0, 0.0485, 0, 'y');
    bolts(base, 12, 0.2, 0.0055, 0.005, 'y', 0, 0.0315, 0);

    // Yaw turret
    this.yawG = new THREE.Group();
    this.yawG.position.y = TURRET_Y;
    this.group.add(this.yawG);
    add(this.yawG, roundedCyl(0.125, 0.06, 0.02), graphite, 0, 0.03, 0);
    add(this.yawG, lathe([[0, 0.06], [0.115, 0.06], [0.118, 0.12], [0.105, 0.25], [0.095, SHOULDER_LOCAL_Y - 0.03], [0, SHOULDER_LOCAL_Y - 0.03]]), white);
    // Shoulder cheeks
    for (const s of [-1, 1]) {
      add(this.yawG, roundedBox(0.05, 0.22, 0.2, 5, 0.02), white, s * 0.108, SHOULDER_LOCAL_Y - 0.02, 0);
      add(this.yawG, alongX(roundedCyl(0.062, 0.03, 0.009)), graphite, s * 0.145, SHOULDER_LOCAL_Y, 0);
      ring(this.yawG, 0.045, 0.0028, accent, s * 0.1605, SHOULDER_LOCAL_Y, 0, 'x');
      bolts(this.yawG, 6, 0.03, 0.0045, 0.004, 'x', s * 0.1615, SHOULDER_LOCAL_Y, 0);
      bolts(this.yawG, 4, 0.098, 0.004, 0.003, 'x', s * 0.134, SHOULDER_LOCAL_Y - 0.02, 0);
    }

    // Shoulder
    this.shoulderG = new THREE.Group();
    this.shoulderG.position.y = SHOULDER_LOCAL_Y;
    this.yawG.add(this.shoulderG);
    add(this.shoulderG, alongX(roundedCyl(0.082, 0.17, 0.02)), graphite);
    add(this.shoulderG, taperedLink(L1, 0.07, 0.056), white);
    add(this.shoulderG, alongX(new THREE.CylinderGeometry(0.036, 0.036, 0.13, 32)), core);
    add(this.shoulderG, new THREE.CylinderGeometry(0.007, 0.007, L1, 12), shaft, 0, L1 / 2, 0);
    seamOn(this.shoulderG, L1, 0.07, 0.056, 0.115);
    seamOn(this.shoulderG, L1, 0.07, 0.056, 0.4);
    hose(this.shoulderG, L1, 0.07, 0.056, 0.13, 0.39);
    const label = new THREE.MeshBasicMaterial({ map: labelTexture(), transparent: true, depthWrite: false });
    const outline = [];
    for (let i = 0; i <= 12; i++) { const y = 0.13 + i * 0.255 / 12; outline.push(new THREE.Vector2(linkRadius(L1, 0.07, 0.056, y) + 0.0004, y)); }
    for (const s of [0, 1]) {
      const m = new THREE.Mesh(new THREE.LatheGeometry(outline, 16, Math.PI / 2 - 0.46 + s * Math.PI, 0.92), label);
      m.renderOrder = 4;
      this.shoulderG.add(m);
    }

    // Elbow
    this.elbowG = new THREE.Group();
    this.elbowG.position.y = L1;
    this.shoulderG.add(this.elbowG);
    add(this.elbowG, alongX(roundedCyl(0.07, 0.15, 0.018)), graphite);
    for (const s of [-1, 1]) {
      add(this.elbowG, alongX(roundedCyl(0.048, 0.012, 0.004)), white, s * 0.081, 0, 0);
    }
    for (const s of [-1, 1]) {
      ring(this.elbowG, 0.058, 0.003, accent, s * 0.0755, 0, 0, 'x');
      bolts(this.elbowG, 6, 0.034, 0.004, 0.003, 'x', s * 0.088, 0, 0);
    }
    add(this.elbowG, taperedLink(L2, 0.054, 0.04), white);
    add(this.elbowG, alongX(new THREE.CylinderGeometry(0.03, 0.03, 0.115, 32)), core);
    add(this.elbowG, new THREE.CylinderGeometry(0.006, 0.006, L2, 12), shaft, 0, L2 / 2, 0);
    seamOn(this.elbowG, L2, 0.054, 0.04, 0.37);
    hose(this.elbowG, L2, 0.054, 0.04, 0.11, 0.38);
    // cable-guide band on forearm
    add(this.elbowG, roundedCyl(0.052, 0.04, 0.012), graphite, 0, L2 * 0.14, 0);

    // Wrist pitch
    this.wristG = new THREE.Group();
    this.wristG.position.y = L2;
    this.elbowG.add(this.wristG);
    add(this.wristG, alongX(roundedCyl(0.047, 0.125, 0.014)), graphite);
    for (const s of [-1, 1]) bolts(this.wristG, 5, 0.028, 0.0035, 0.003, 'x', s * 0.0635, 0, 0);
    add(this.wristG, roundedCyl(0.04, 0.09, 0.014), white, 0, 0.045, 0);
    ring(this.wristG, 0.0415, 0.0025, accent, 0, 0.082, 0, 'y');

    add(this.wristG, alongX(new THREE.CylinderGeometry(0.02, 0.02, 0.095, 24)), core);

    // Wrist roll + gripper
    this.rollG = new THREE.Group();
    this.wristG.add(this.rollG);
    add(this.rollG, roundedCyl(0.044, 0.03, 0.01), graphite, 0, 0.095, 0);
    add(this.rollG, roundedBox(0.2, 0.04, 0.075, 5, 0.012), white, 0, PALM_Y, 0);
    add(this.rollG, roundedBox(0.19, 0.012, 0.03, 3, 0.004), graphite, 0, 0.155, 0);
    // twin guide rods the fingers slide along
    for (const s of [-1, 1]) {
      const rod = new THREE.CylinderGeometry(0.003, 0.003, 0.188, 12);
      rod.rotateZ(Math.PI / 2);
      add(this.rollG, rod, steel, 0, 0.1545, s * 0.019);
    }

    this.fingers = [];
    for (const s of [-1, 1]) {
      const f = new THREE.Group();
      f.position.y = FINGER_Y;
      this.rollG.add(f);
      add(f, roundedBox(FINGER_W, FINGER_LEN, 0.05, 4, 0.006), graphite);
      // rubber pad on inner face
      add(f, roundedBox(0.006, FINGER_LEN * 0.8, 0.045, 3, 0.0025), rubber, -s * (FINGER_W / 2 - 0.003 + 0.0005), -0.006, 0);
      this.fingers.push({ g: f, side: s });
    }

    this.palmNode = new THREE.Object3D();
    this.palmNode.position.y = PALM_Y;
    this.rollG.add(this.palmNode);

    this.tcpNode = new THREE.Object3D();
    this.tcpNode.position.y = TCP;
    this.rollG.add(this.tcpNode);

    this.group.traverse((o) => {
      // @ts-expect-error untyped JS (checkJs): array spread / ad-hoc property
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    });
  }

  /** Colour of the base light ring, eased. Purely visual. */
  setStatus(hex, dt) {
    this.mats.status.emissive.lerp(this._status.setHex(hex), 1 - Math.exp(-dt / 0.12));
  }

  /* ---------- kinematics ---------- */

  // Returns [yaw, shoulder, elbow, wrist, roll] or null if unreachable / out of limits.
  solveIK(pos, yaw, prevRoll, maxRollJump = Infinity, remember = true) {
    const r = Math.hypot(pos.x, pos.z);
    if (r < 0.14 || pos.y < ARM.minTcpY - 1e-6) return null;
    const q0 = Math.atan2(pos.x, pos.z);
    const lim = JOINTS;
    if (q0 < lim[0].min || q0 > lim[0].max) return null;

    // Prefer a vertical tool; otherwise the smallest tilt that is feasible (fine steps keep
    // the solution continuous as the target moves, so the arm does not flicker at the edge).
    const sgn = this._tiltSign || 1;
    // Gripper is symmetric under 180deg: pick the equivalent roll nearest the current one.
    const want = q0 - yaw;
    let roll = null;
    for (let m = -3; m <= 3; m++) {
      const cand = want + m * Math.PI;
      if (Math.abs(cand) > lim[4].max) continue;
      if (roll === null || Math.abs(cand - prevRoll) < Math.abs(roll - prevRoll)) roll = cand;
    }
    if (roll === null || Math.abs(roll - prevRoll) > maxRollJump) return null;

    for (let k = 0; k <= 2 * MAX_TILT_STEPS; k++) {
      const dphi = k === 0 ? 0 : (k % 2 ? sgn : -sgn) * Math.ceil(k / 2) * TILT_STEP;
      const phi = Math.PI + dphi;
      // keep the lowest fingertip corner above the floor (tilting lowers it)
      const ad = Math.abs(dphi);
      if (pos.y - tipDrop(ad, roll, ARM.fingerHalfTravel) < FLOOR_MARGIN) continue;
      const Wr = r - TCP * Math.sin(phi);
      const Wy = pos.y - TCP * Math.cos(phi) - shoulderY;
      const d2 = Wr * Wr + Wy * Wy;
      const c = (d2 - L1 * L1 - L2 * L2) / (2 * L1 * L2);
      if (c < -1 || c > 1) continue;
      const q2 = Math.acos(c);
      const q1 = Math.atan2(Wr, Wy) - Math.atan2(L2 * Math.sin(q2), L1 + L2 * c);
      const q3 = wrapPi(phi - q1 - q2);
      if (q1 < lim[1].min || q1 > lim[1].max) continue;
      if (q2 < lim[2].min || q2 > lim[2].max) continue;
      if (q3 < lim[3].min || q3 > lim[3].max) continue;
      if (remember && dphi !== 0) this._tiltSign = Math.sign(dphi);
      return [q0, q1, q2, q3, roll];
    }
    return null;
  }

  // Forward kinematics from joint angles -> TCP position and world yaw of the fingers.
  forward(q) {
    if (!q) { q = this._fq || (this._fq = [0, 0, 0, 0, 0]); for (let i = 0; i < 5; i++) q[i] = this.q[i].v; }
    const a1 = q[1], a2 = q[1] + q[2], a3 = a2 + q[3];
    const r = L1 * Math.sin(a1) + L2 * Math.sin(a2) + TCP * Math.sin(a3);
    const y = shoulderY + L1 * Math.cos(a1) + L2 * Math.cos(a2) + TCP * Math.cos(a3);
    return {
      pos: new THREE.Vector3(r * Math.sin(q[0]), y, r * Math.cos(q[0])),
      yaw: q[0] - q[4],
    };
  }

  /* ---------- control API ---------- */

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === 'cartesian') this._syncTargetFromJoints();
  }

  _syncTargetFromJoints() {
    const f = this.forward();
    const roll = this.q[4].v;
    const tryPos = (p) => {
      const sol = this.solveIK(p, f.yaw, roll);
      if (sol) { this._commit(p, f.yaw, sol); return true; }
      return false;
    };
    const p = f.pos.clone();
    p.y = Math.max(p.y, ARM.minTcpY);
    for (let i = 0; i < 20; i++) {
      if (tryPos(p)) return;
      p.y += 0.02;
      p.x *= 0.98; p.z *= 0.98;
    }
    this._commit(this._lastValid.pos, f.yaw, this.solveIK(this._lastValid.pos, f.yaw, roll));
  }

  _commit(pos, yaw, sol) {
    this.target.pos.copy(pos);
    this.target.yaw = yaw;
    this._lastValid.pos.copy(pos);
    if (sol) sol.forEach((v, i) => { this.q[i].t = v; });
  }

  // Cartesian nudge. Slides along the workspace boundary instead of sticking.
  moveTarget(dx, dy, dz, dyaw) {
    const t = this.target;
    const yaw = t.yaw + dyaw;
    const roll = this.q[4].t;
    const r = Math.hypot(t.pos.x, t.pos.z) || 1;
    const ux = t.pos.x / r, uz = t.pos.z / r;
    const a = dx * ux + dz * uz;           // radial part
    const b = -dx * uz + dz * ux;          // tangential part
    const cands = [
      [dx, dy, dz],
      [-b * uz, dy, b * ux],
      [a * ux, dy, a * uz],
      [-b * uz, 0, b * ux],
      [a * ux, 0, a * uz],
      [0, dy, 0],
      [0, 0, 0],
    ];
    for (const [cx, cy, cz] of cands) {
      const p = new THREE.Vector3(
        clamp(t.pos.x + cx, -1.1, 1.1),
        clamp(t.pos.y + cy, ARM.minTcpY, 0.85),
        clamp(t.pos.z + cz, -1.1, 1.1)
      );
      const sol = this.solveIK(p, yaw, roll, 0.6);
      if (sol) { this._commit(p, yaw, sol); return true; }
    }
    return false;
  }

  setJointTarget(i, v) {
    this.q[i].t = clamp(v, JOINTS[i].min, JOINTS[i].max);
  }

  setGripperTarget(half) {
    this.grip.t = clamp(half, 0, ARM.fingerHalfTravel);
  }

  /** Exact, JSON-safe controller + joint state. */
  capture() {
    const t = this.target.pos, l = this._lastValid.pos;
    return {
      q: this.q.map((j) => [j.v, j.vel, j.t]),
      grip: [this.grip.v, this.grip.vel, this.grip.t, this.grip.min],
      target: [t.x, t.y, t.z, this.target.yaw],
      lastValid: [l.x, l.y, l.z],
      tilt: this._tiltSign || 1,
      mode: this.mode,
      fine: this.fine,
      precise: this.precise,
      breath: [this.clock, this.breathF, this.breathT],
    };
  }

  restore(s) {
    s.q.forEach(([v, vel, t], i) => { this.q[i].v = v; this.q[i].vel = vel; this.q[i].t = t; });
    [this.grip.v, this.grip.vel, this.grip.t, this.grip.min] = s.grip;
    this.target.pos.set(s.target[0], s.target[1], s.target[2]);
    this.target.yaw = s.target[3];
    // @ts-expect-error untyped JS (checkJs): array spread / ad-hoc property
    this._lastValid.pos.set(...s.lastValid);
    this._tiltSign = s.tilt;
    this.mode = s.mode;
    this.fine = s.fine;
    this.precise = s.precise;
    [this.clock, this.breathF, this.breathT] = s.breath;
    this._apply(ZERO4);
    this.group.updateMatrixWorld(true);
  }

  /** Per-step command: the controller's outputs (joint targets, gripper, target pose). */
  command() {
    const t = this.target.pos;
    return [
      this.q[0].t, this.q[1].t, this.q[2].t, this.q[3].t, this.q[4].t,
      this.grip.t, this.fine ? 1 : 0, t.x, t.y, t.z, this.target.yaw, this.mode === 'joints' ? 1 : 0,
      this.precise ? 1 : 0,
    ];
  }

  applyCommand(c) {
    for (let i = 0; i < 5; i++) this.q[i].t = c[i];
    this.grip.t = c[5];
    this.fine = c[6] === 1;
    this.target.pos.set(c[7], c[8], c[9]);
    this.target.yaw = c[10];
    this._lastValid.pos.set(c[7], c[8], c[9]);
    this.mode = c[11] === 1 ? 'joints' : 'cartesian';
    this.precise = c[12] === 1;
  }

  /** Absolute Cartesian target through the same IK as the keyboard. False if out of reach. */
  setTargetPose(x, y, z, yaw) {
    const p = this._pose.set(x, Math.max(y, ARM.minTcpY), z);
    const sol = this.solveIK(p, yaw, this.q[4].t, 0.6);
    if (!sol) return false;
    this._commit(p, yaw, sol);
    return true;
  }

  /** Is this TCP position reachable (tool down, any wrist roll)? Does not touch controller state. */
  canReach(x, y, z) {
    return !!this.solveIK(this._probe.set(x, Math.max(y, ARM.minTcpY), z), Math.atan2(x, z), 0, Infinity, false);
  }

  /* ---------- dynamics ---------- */

  step(dt) {
    const st = this.fine ? 0.26 : 0.15;
    for (let i = 0; i < 5; i++) smoothDamp(this.q[i], st, 4.0, dt);
    smoothDamp(this.grip, 0.09, 0.6, dt);
    if (this.grip.v < this.grip.min) {
      this.grip.v = this.grip.min;
      if (this.grip.vel < 0) this.grip.vel = 0;
    }

    // Idle breathing: a tiny deterministic sway (a function of sim time, so replays match).
    this.clock += dt;
    this.breathF += (this.breathT - this.breathF) * (1 - Math.exp(-dt / 0.3));
    const b = this._b;
    for (let i = 0; i < 4; i++) b[i] = BREATH[i].a * this.breathF * Math.sin(TAU * BREATH[i].f * this.clock + BREATH[i].p);

    this._floorGuard(b);
    this._apply(b);
    this.group.updateMatrixWorld(true);
  }

  // Joint-space lag can briefly cut a corner through the floor. If the actual fingertip would
  // dip below it, lift the wrist point just enough (keeping the tool tilt) so it never clips.
  _floorGuard(b) {
    const q = this.q;
    const s = q[1].v + b[1], e = q[2].v + b[2], w = q[3].v + b[3], roll = q[4].v;
    const phi = s + e + w;
    const r = L1 * Math.sin(s) + L2 * Math.sin(s + e) + TCP * Math.sin(phi);
    const y = shoulderY + L1 * Math.cos(s) + L2 * Math.cos(s + e) + TCP * Math.cos(phi);
    const ad = Math.abs(wrapPi(phi - Math.PI));
    const deficit = FLOOR_MARGIN + tipDrop(ad, roll, this.grip.v) - y;
    if (deficit <= 0) return;
    const Wr = r - TCP * Math.sin(phi);
    const Wy = y + deficit - TCP * Math.cos(phi) - shoulderY;
    const c = (Wr * Wr + Wy * Wy - L1 * L1 - L2 * L2) / (2 * L1 * L2);
    if (c < -1 || c > 1) return;
    const q2 = Math.acos(c);
    const q1 = Math.atan2(Wr, Wy) - Math.atan2(L2 * Math.sin(q2), L1 + L2 * c);
    if (q1 < JOINTS[1].min || q1 > JOINTS[1].max || q2 < JOINTS[2].min || q2 > JOINTS[2].max) return;
    q[1].v = q1 - b[1];
    q[2].v = q2 - b[2];
    q[3].v = phi - q1 - q2 - b[3];
  }

  _apply(b = ZERO4) {
    const q = this.q;
    this.yawG.rotation.y = q[0].v + b[0];
    this.shoulderG.rotation.x = q[1].v + b[1];
    this.elbowG.rotation.x = q[2].v + b[2];
    this.wristG.rotation.x = q[3].v + b[3];
    this.rollG.rotation.y = q[4].v;
    for (const f of this.fingers) f.g.position.x = f.side * (this.grip.v + FINGER_W / 2);
  }
}

// Critically damped spring (exact-ish SmoothDamp), with a speed cap. State is {v, vel, t}.
function smoothDamp(s, smoothTime, maxSpeed, dt) {
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const maxChange = maxSpeed * smoothTime;
  const change = clamp(s.v - s.t, -maxChange, maxChange);
  const target = s.v - change;
  const temp = (s.vel + omega * change) * dt;
  s.vel = (s.vel - omega * temp) * e;
  let out = target + (change + temp) * e;
  if ((s.t - s.v > 0) === (out > s.t)) { out = s.t; s.vel = 0; }
  s.v = out;
}
