import { test, expect } from '@playwright/test';

// Drives the real app through a fake navigator.getGamepads(). Button indices follow the
// "standard" mapping: 0 A, 1 B, 2 X, 3 Y, 4 LB, 6 LT, 8 View, 9 Menu.
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => { throw e; });
  await page.addInitScript(() => {
    const fake = {
      id: 'Fake Xbox Controller', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    };
    window.__pad = {
      on: false,
      fake,
      set(i, down) { fake.buttons[i] = { pressed: down, value: down ? 1 : 0 }; },
    };
    navigator.getGamepads = () => (window.__pad.on ? [fake, null, null, null] : [null, null, null, null]);
  });
  await page.goto('/?debug');
  await page.waitForFunction(() => window.__app, null, { timeout: 30_000 });
});

const frames = (page, n = 3) => page.evaluate((count) => new Promise((done) => {
  const tick = () => (count-- > 0 ? requestAnimationFrame(tick) : done());
  tick();
}), n);
const connect = async (page) => { await page.evaluate(() => { window.__pad.on = true; }); await frames(page); };
const disconnect = async (page) => { await page.evaluate(() => { window.__pad.on = false; }); await frames(page); };
const stick = (page, axes) => page.evaluate((a) => { window.__pad.fake.axes = a; }, axes);
const press = async (page, i) => {
  await page.evaluate((b) => window.__pad.set(b, true), i);
  await frames(page);
  await page.evaluate((b) => window.__pad.set(b, false), i);
  await frames(page);
};
const target = (page) => page.evaluate(() => window.__app.arm.capture().target);

test('the hint and the messages follow the connection', async ({ page }) => {
  const hint = page.locator('.hint .pads');
  await expect(hint).toBeHidden();
  await connect(page);
  await expect(page.locator('.rec .note')).toHaveText('Controller connected');
  await expect(hint).toBeVisible();
  await disconnect(page);
  await expect(page.locator('.rec .note')).toHaveText('Controller disconnected');
  await expect(hint).toBeHidden();
});

test('the left stick moves the arm away from the viewer, like W', async ({ page }) => {
  await connect(page);
  const before = await target(page);
  const dir = await page.evaluate(() => {
    const v = window.__app.camera.getWorldDirection(new window.__app.THREE.Vector3());
    return [v.x, v.z];
  });
  await stick(page, [0, -1, 0, 0]);
  // wait for the movement, not for a time: software rendering can be slow
  await page.waitForFunction(([b, d]) => {
    const t = window.__app.arm.capture().target;
    return (t[0] - b[0]) * d[0] + (t[2] - b[2]) * d[1] > 0.02;
  }, [before, dir], { timeout: 20_000 });
});

test('stick speed is analog and adds to the keyboard without exceeding full speed', async ({ page }) => {
  // Run the input controller directly so the speeds do not depend on the frame rate.
  const v = await page.evaluate(() => {
    const { input } = window.__app;
    const settle = (fwd, keys) => {
      input.keys = new Set(keys);
      input.pad = { sticks: { fwd, side: 0, lift: 0, yaw: 0 }, fine: false };
      input.v.fwd = 0;
      for (let i = 0; i < 200; i++) input.update(1 / 120);
      return input.v.fwd;
    };
    return { half: settle(0.5, []), both: settle(1, ['KeyW']), opposed: settle(-1, ['KeyW']) };
  });
  expect(v.half).toBeCloseTo(0.5, 2);
  expect(v.both).toBeCloseTo(1, 2);
  expect(v.opposed).toBeCloseTo(0, 2);
});

test('A toggles the gripper once per press', async ({ page }) => {
  await connect(page);
  const open = () => page.evaluate(() => window.__app.input.gripOpen);
  expect(await open()).toBe(true);
  await page.evaluate(() => window.__pad.set(0, true));
  await frames(page, 15);
  expect(await open()).toBe(false);
  await page.evaluate(() => window.__pad.set(0, false));
  await frames(page);
  await press(page, 0);
  expect(await open()).toBe(true);
});

test('the arm stops when the controller disconnects mid-move', async ({ page }) => {
  await connect(page);
  await stick(page, [1, 0, 0, 0]);
  await page.waitForFunction(() => window.__app.input.v.side > 0.5);
  await disconnect(page);
  await page.waitForFunction(() => window.__app.input.v.side === 0);
  const a = await target(page);
  await frames(page, 15);
  expect(await target(page)).toEqual(a);
});

test('LT + right stick orbits the camera and leaves the arm alone', async ({ page }) => {
  await connect(page);
  const read = () => page.evaluate(() => ({ az: window.__app.controls.getAzimuthalAngle(), t: window.__app.arm.capture().target }));
  const before = await read();
  await page.evaluate(() => window.__pad.set(6, true));
  await stick(page, [0, 0, 1, 0]);
  await page.waitForFunction((az) => Math.abs(window.__app.controls.getAzimuthalAngle() - az) > 0.05, before.az, { timeout: 20_000 });
  await stick(page, [0, 0, 0, 0]);
  const after = await read();
  expect(after.t).toEqual(before.t);
});

test('a recording made with the controller replays with "Replay verified"', async ({ page }) => {
  await connect(page);
  await press(page, 9);                       // Menu: record
  expect(await page.evaluate(() => window.__app.rec.recording)).toBe(true);
  await stick(page, [0.6, -0.8, 0, 0.7]);     // move and lower
  await page.waitForFunction(() => window.__app.rec.step > 60);
  await press(page, 0);                       // close the gripper
  await stick(page, [0, 0, 1, -0.5]);         // turn and raise
  await page.waitForFunction(() => window.__app.rec.step > 140);
  await stick(page, [0, 0, 0, 0]);
  await press(page, 9);                       // stop
  const events = await page.evaluate(() => window.__app.rec.data.events.length);
  expect(events).toBeGreaterThan(20);

  await press(page, 2);                       // X: replay
  expect(await page.evaluate(() => window.__app.rec.replaying)).toBe(true);
  await press(page, 2);                       // X: pause
  expect(await page.evaluate(() => window.__app.rec.paused)).toBe(true);
  await press(page, 2);                       // X: resume, which must work while paused
  expect(await page.evaluate(() => window.__app.rec.paused)).toBe(false);
  await expect(page.locator('.rec .note')).toContainText('Replay verified', { timeout: 60_000 });
});

test('the panels and Auto-Build can be used from the controller alone', async ({ page }) => {
  await connect(page);
  await press(page, 13);                      // D-pad down: next panel
  await press(page, 13);
  await expect(page.getByRole('tab', { name: 'Auto-Build' })).toHaveAttribute('aria-selected', 'true');
  await press(page, 7);                       // RT: start
  expect(await page.evaluate(() => window.__app.build.running)).toBe(true);
  await press(page, 1);                       // B: cancel
  expect(await page.evaluate(() => window.__app.build.running)).toBe(false);
});
