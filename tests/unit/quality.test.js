import test from 'node:test';
import assert from 'node:assert/strict';
import { pickQuality, FrameWatch } from '../../src/quality.js';

test('a real GPU gets high quality', () => {
  assert.equal(pickQuality({ gpu: 'ANGLE (Apple, Apple M1 Pro, OpenGL 4.1)' }), 'high');
});

test('software renderers and touch devices start on low', () => {
  assert.equal(pickQuality({ gpu: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' }), 'low');
  assert.equal(pickQuality({ gpu: 'llvmpipe (LLVM 15.0.7, 256 bits)' }), 'low');
  assert.equal(pickQuality({ gpu: 'Apple GPU', coarse: true }), 'low');
});

test('?quality= wins over detection, and nonsense is ignored', () => {
  assert.equal(pickQuality({ gpu: 'SwiftShader', override: 'high' }), 'high');
  assert.equal(pickQuality({ gpu: 'Apple M1', override: 'low' }), 'low');
  assert.equal(pickQuality({ gpu: 'Apple M1', override: 'ultra' }), 'high');
});

const run = (w, dt, n) => { let hits = 0; for (let i = 0; i < n; i++) if (w.tick(dt)) hits++; return hits; };

test('frame watch: steady 60 fps never asks for a downgrade', () => {
  assert.equal(run(new FrameWatch(), 1 / 60, 2000), 0);
});

test('frame watch: a browser capped at 30 fps (battery saver) is not a slow GPU', () => {
  assert.equal(run(new FrameWatch(), 1 / 30, 2000), 0);
});

test('frame watch: sustained slow frames ask for a downgrade', () => {
  assert.ok(run(new FrameWatch(), 1 / 20, 200) >= 1);
});

test('frame watch: a short hitch or a background tab does not count', () => {
  const w = new FrameWatch();
  assert.equal(run(w, 1 / 60, 200) + run(w, 1 / 15, 5) + run(w, 1 / 60, 200), 0);
  assert.equal(run(w, 3, 500), 0);
});
