import test from 'node:test';
import assert from 'node:assert/strict';
import { GamepadInput, radialDeadZone, BTN, DEAD_ZONE, RESET_HOLD_MS } from '../../src/gamepad.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not close to ${b}`);

// A fake standard-mapping pad. `held` is a list of button indices.
const pad = ({ axes = [0, 0, 0, 0], held = [], ...rest } = {}) => ({
  id: 'Xbox Wireless Controller', index: 0, connected: true, mapping: 'standard', axes,
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i), value: held.includes(i) ? 1 : 0 })),
  ...rest,
});

function setup() {
  const log = [];
  const gp = new GamepadInput({
    onAction: (name) => log.push(name),
    onConnect: () => log.push('connect'),
    onDisconnect: () => log.push('disconnect'),
    onUnsupported: () => log.push('unsupported'),
  });
  return { gp, log };
}
// A pad that connected with nothing held, with the log cleared.
function connected() {
  const s = setup();
  s.gp.poll([pad()], 0);
  s.log.length = 0;
  return s;
}

/* ---------- dead zone ---------- */

test('dead zone: a stick resting slightly off centre reads exactly zero', () => {
  const out = radialDeadZone(0.1, -0.1, DEAD_ZONE, { x: 9, y: 9 });
  assert.equal(out.x, 0);
  assert.equal(out.y, 0);
});

test('dead zone: output starts smoothly from zero at the edge', () => {
  const out = radialDeadZone(DEAD_ZONE + 0.001, 0, DEAD_ZONE, { x: 0, y: 0 });
  assert.ok(out.x > 0 && out.x < 0.01, String(out.x));
});

test('dead zone: full deflection reads 1, and half is about half', () => {
  near(radialDeadZone(1, 0, DEAD_ZONE, { x: 0, y: 0 }).x, 1);
  const half = radialDeadZone(0.5, 0, DEAD_ZONE, { x: 0, y: 0 }).x;
  assert.ok(half > 0.35 && half < 0.55, String(half));
});

test('dead zone: it is radial, so the direction is kept and the length never exceeds 1', () => {
  const a = radialDeadZone(0.3, 0.4, DEAD_ZONE, { x: 0, y: 0 });
  near(a.y / a.x, 4 / 3);
  const b = radialDeadZone(1, 1, DEAD_ZONE, { x: 0, y: 0 });
  near(Math.hypot(b.x, b.y), 1);
});

/* ---------- sticks ---------- */

test('left stick: up is forward, right is right', () => {
  const { gp } = connected();
  gp.poll([pad({ axes: [0, -1, 0, 0] })], 16);
  near(gp.sticks.fwd, 1); near(gp.sticks.side, 0);
  gp.poll([pad({ axes: [1, 0, 0, 0] })], 32);
  near(gp.sticks.side, 1); near(gp.sticks.fwd, 0);
});

test('right stick: up raises, right turns the wrist like E', () => {
  const { gp } = connected();
  gp.poll([pad({ axes: [0, 0, 0, -1] })], 16);
  near(gp.sticks.lift, 1); near(gp.sticks.yaw, 0);
  gp.poll([pad({ axes: [0, 0, 1, 0] })], 32);
  near(gp.sticks.yaw, 1); near(gp.sticks.lift, 0);
});

/* ---------- buttons ---------- */

test('a held button fires once, and again only after a release', () => {
  const { gp, log } = connected();
  for (let i = 1; i < 60; i++) gp.poll([pad({ held: [BTN.A] })], i * 16);
  assert.deepEqual(log, ['gripper']);
  gp.poll([pad()], 1000);
  gp.poll([pad({ held: [BTN.A] })], 1016);
  assert.deepEqual(log, ['gripper', 'gripper']);
});

test('each button triggers its own action', () => {
  const expected = {
    A: 'gripper', B: 'cancelBuild', X: 'autopilot', Y: 'toggleMode', MENU: 'record',
    LEFT: 'front', UP: 'top', RIGHT: 'hero', DOWN: 'nextTab', RT: 'go',
  };
  for (const [name, action] of Object.entries(expected)) {
    const { gp, log } = connected();
    gp.poll([pad({ held: [BTN[name]] })], 16);
    assert.deepEqual(log, [action], name);
  }
});

test('either bumper gives fine motion, only while held', () => {
  const { gp } = connected();
  for (const b of [BTN.LB, BTN.RB]) {
    gp.poll([pad({ held: [b] })], 16);
    assert.equal(gp.fine, true);
    gp.poll([pad()], 32);
    assert.equal(gp.fine, false);
  }
});

test('View resets only after being held, and only once per hold', () => {
  const { gp, log } = connected();
  const held = [pad({ held: [BTN.VIEW] })];
  gp.poll(held, 100);
  gp.poll(held, 100 + RESET_HOLD_MS - 1);
  assert.deepEqual(log, []);
  gp.poll(held, 100 + RESET_HOLD_MS);
  gp.poll(held, 5000);
  assert.deepEqual(log, ['reset']);
});

test('a short tap on View does nothing, and two taps do not add up', () => {
  const { gp, log } = connected();
  gp.poll([pad({ held: [BTN.VIEW] })], 100);
  gp.poll([pad()], 400);
  gp.poll([pad({ held: [BTN.VIEW] })], 500);
  gp.poll([pad({ held: [BTN.VIEW] })], 800);
  assert.deepEqual(log, []);
});

/* ---------- connection and focus ---------- */

test('connect and disconnect are each reported once', () => {
  const { gp, log } = setup();
  gp.poll([null, null], 0);
  gp.poll([null, pad({ index: 1 })], 16);
  gp.poll([null, pad({ index: 1 })], 32);
  assert.equal(gp.connected, true);
  gp.poll([null, null], 48);
  gp.poll([null, null], 64);
  assert.equal(gp.connected, false);
  assert.deepEqual(log, ['connect', 'disconnect']);
});

test('disconnecting while moving zeroes the sticks and releases the buttons', () => {
  const { gp } = connected();
  gp.poll([pad({ axes: [1, 0, 0, -1], held: [BTN.LB, BTN.LT] })], 16);
  gp.poll([null], 32);
  assert.deepEqual(gp.sticks, { fwd: 0, side: 0, lift: 0, yaw: 0 });
  assert.deepEqual(gp.look, { x: 0, y: 0 });
  assert.equal(gp.fine, false);
});

test('a pad reported with connected: false counts as gone', () => {
  const { gp, log } = connected();
  gp.poll([pad({ connected: false, axes: [1, 0, 0, 0] })], 16);
  assert.equal(gp.sticks.side, 0);
  assert.deepEqual(log, ['disconnect']);
});

test('losing focus stops motion without reporting a disconnect', () => {
  const { gp, log } = connected();
  gp.poll([pad({ axes: [1, 0, 0, 0] })], 16);
  gp.poll([pad({ axes: [1, 0, 0, 0] })], 32, false);
  assert.equal(gp.sticks.side, 0);
  assert.equal(gp.connected, true);
  assert.deepEqual(log, []);
});

test('buttons already held on connect do not fire until pressed again', () => {
  const { gp, log } = setup();
  gp.poll([pad({ held: [BTN.A, BTN.VIEW] })], 0);
  gp.poll([pad({ held: [BTN.A, BTN.VIEW] })], 2000);
  assert.deepEqual(log, ['connect']);
  gp.poll([pad()], 2016);
  gp.poll([pad({ held: [BTN.A] })], 2032);
  assert.deepEqual(log, ['connect', 'gripper']);
});

test('buttons already held on refocus do not fire', () => {
  const { gp, log } = connected();
  gp.poll([pad()], 16, false);
  gp.poll([pad({ held: [BTN.MENU, BTN.VIEW] })], 32);
  gp.poll([pad({ held: [BTN.MENU, BTN.VIEW] })], 2000);
  assert.deepEqual(log, []);
});

test('the first standard pad is used and others are skipped', () => {
  const { gp, log } = setup();
  gp.poll([pad({ mapping: '', axes: [1, 0, 0, 0] }), pad({ index: 1, axes: [0, -1, 0, 0] })], 0);
  near(gp.sticks.fwd, 1); near(gp.sticks.side, 0);
  assert.deepEqual(log, ['connect']);
});

test('a non-standard pad is reported once and never read', () => {
  const { gp, log } = setup();
  const odd = [pad({ mapping: '', axes: [1, 1, 1, 1], held: [BTN.A] })];
  gp.poll(odd, 0);
  gp.poll(odd, 16);
  assert.equal(gp.connected, false);
  assert.equal(gp.sticks.side, 0);
  assert.deepEqual(log, ['unsupported']);
});

test('swapping to another pad does not fire a button held on the new one', () => {
  const { gp, log } = connected();
  gp.poll([null, pad({ index: 1, held: [BTN.A] })], 16);
  assert.ok(!log.includes('gripper'));
});

/* ---------- extras ---------- */

test('holding LT turns the right stick into a camera stick', () => {
  const { gp } = connected();
  gp.poll([pad({ axes: [0, -1, 1, 0], held: [BTN.LT] })], 16);
  near(gp.look.x, 1);
  assert.equal(gp.sticks.yaw, 0);
  assert.equal(gp.sticks.lift, 0);
  near(gp.sticks.fwd, 1);          // the left stick keeps moving the arm
});

test('rumble plays only on a pad used in the last few seconds', () => {
  const { gp } = setup();
  const played = [];
  const p = (o) => pad({ ...o, vibrationActuator: { playEffect: (type) => { played.push(type); return Promise.resolve(); } } });
  gp.poll([p()], 0);
  gp.rumble(0.5, 50);
  assert.deepEqual(played, []);
  gp.poll([p({ axes: [1, 0, 0, 0] })], 16);
  gp.rumble(0.5, 50);
  assert.deepEqual(played, ['dual-rumble']);
  gp.poll([p()], 60_000);
  gp.rumble(0.5, 50);
  assert.equal(played.length, 1);
});

test('rumble is a no-op on pads without a motor', () => {
  const { gp } = connected();
  gp.poll([pad({ axes: [1, 0, 0, 0] })], 16);
  assert.doesNotThrow(() => gp.rumble(1, 50));
});
