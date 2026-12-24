// Decides how much rendering work the machine can take. No three, so it is unit tested in Node.

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/** 'high' (post-processing) or 'low' (plain render). `override` comes from ?quality= in the URL. */
export function pickQuality({ gpu = '', coarse = false, override = null }) {
  if (override === 'high' || override === 'low') return override;
  return coarse || SOFTWARE.test(gpu) ? 'low' : 'high';
}

const WINDOW = 90;          // frames per verdict
const SLOW = 1 / 24;        // average frame time that counts as too slow (30 fps is a common battery cap)
const GAP = 0.25;           // longer than this is a hidden tab or a stall, not rendering cost

/** Feed it frame times; tick() returns true when the last window was too slow on average. */
export class FrameWatch {
  constructor() { this.reset(); }

  reset() { this._n = 0; this._sum = 0; }

  tick(dt) {
    if (dt > GAP) { this.reset(); return false; }
    this._sum += dt;
    if (++this._n < WINDOW) return false;
    const slow = this._sum / this._n > SLOW;
    this.reset();
    return slow;
  }
}
