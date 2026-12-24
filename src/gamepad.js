// Gamepad logic: dead zone, button mapping, press detection, connect / disconnect.
// Deliberately free of three and the DOM so the unit tests can run it in plain Node.
// main.js calls poll() once per rendered frame; Input.update() reads `sticks` and `fine`.

export const DEAD_ZONE = 0.15;
export const RESET_HOLD_MS = 500;
const RUMBLE_IDLE_MS = 5000;   // no rumble for a pad that is just lying on the desk

// Button indices of the "standard" mapping, with their Xbox names.
export const BTN = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9,
  UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
};

// Fired once per press. View is separate because it has to be held.
const PRESS = [
  [BTN.A, 'gripper'],
  [BTN.B, 'cancelBuild'],
  [BTN.X, 'autopilot'],
  [BTN.Y, 'toggleMode'],
  [BTN.MENU, 'record'],
  [BTN.LEFT, 'front'],
  [BTN.UP, 'top'],
  [BTN.RIGHT, 'hero'],
  [BTN.DOWN, 'nextTab'],
  [BTN.RT, 'go'],
];

/** Radial dead zone, rescaled so the output runs smoothly from 0 at the edge to 1. Writes to `out`. */
export function radialDeadZone(x, y, dz, out) {
  const len = Math.hypot(x, y);
  if (!(len > dz)) { out.x = out.y = 0; return out; }
  const k = Math.min(1, (len - dz) / (1 - dz)) / len;
  out.x = x * k;
  out.y = y * k;
  return out;
}

const isDown = (pad, i) => {
  const b = pad.buttons[i];
  return !!b && (b.pressed || b.value > 0.5);
};

/** @type {(...args: any[]) => any} */
const noop = () => {};

export class GamepadInput {
  constructor({ onAction = noop, onConnect = noop, onDisconnect = noop, onUnsupported = noop } = {}) {
    this.onAction = onAction;
    this.onConnect = onConnect;
    this.onDisconnect = onDisconnect;
    this.onUnsupported = onUnsupported;
    this.sticks = { fwd: 0, side: 0, lift: 0, yaw: 0 };   // arm motion, each in [-1, 1]
    this.look = { x: 0, y: 0 };                           // camera motion (LT held), y positive = up
    this.fine = false;
    this.connected = false;
    this.held = [];              // current button states, by index
    this._pad = null;            // latest snapshot of the pad in use
    this._index = -1;
    this._primed = false;        // false: take the current buttons as the baseline, fire nothing
    this._viewSince = null;      // time View went down, null when up or already used
    this._warned = false;
    this._now = 0;
    this._usedAt = -Infinity;
    this._l = { x: 0, y: 0 };
    this._r = { x: 0, y: 0 };
  }

  /**
   * Read the pads and fire button actions. Call once per rendered frame.
   * @param {ArrayLike<any>} pads result of navigator.getGamepads()
   * @param {number} now milliseconds
   * @param {boolean} focused whether the page has focus
   */
  poll(pads, now, focused = true) {
    this._now = now;
    // Browsers freeze or hide pad state in the background, so it can't be trusted there.
    if (!focused) { this.clear(); return; }

    const pad = this._pick(pads);
    if (!pad) {
      this.clear();
      if (this.connected) { this.connected = false; this._index = -1; this.onDisconnect(); }
      return;
    }
    if (this.connected && pad.index !== this._index) this.clear();
    this._index = pad.index;
    this._pad = pad;
    if (!this.connected) { this.connected = true; this.onConnect(); }

    this._readSticks(pad);
    this._readButtons(pad, now);
  }

  /** Stop all motion and forget held buttons. Whatever is held next time counts as already held. */
  clear() {
    const s = this.sticks;
    s.fwd = s.side = s.lift = s.yaw = 0;
    this.look.x = this.look.y = 0;
    this.fine = false;
    this.held.fill(false);
    this._pad = null;
    this._primed = false;
    this._viewSince = null;
  }

  /** Short vibration, if the pad has a motor and is actually being used. */
  rumble(strength, ms) {
    const motor = this._pad && this._pad.vibrationActuator;
    if (!motor || !motor.playEffect || this._now - this._usedAt > RUMBLE_IDLE_MS) return;
    const p = motor.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 });
    if (p && p.catch) p.catch(noop);
  }

  _pick(pads) {
    let odd = false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      if (p.mapping === 'standard') return p;
      odd = true;
    }
    if (odd && !this._warned) this.onUnsupported();
    this._warned = odd;
    return null;
  }

  _readSticks(pad) {
    const { sticks, look, _l: l, _r: r } = this;
    radialDeadZone(pad.axes[0], pad.axes[1], DEAD_ZONE, l);
    radialDeadZone(pad.axes[2], pad.axes[3], DEAD_ZONE, r);
    if (l.x || l.y || r.x || r.y) this._usedAt = this._now;
    // stick Y is negative when pushed up
    sticks.side = l.x;
    sticks.fwd = 0 - l.y;
    const camera = isDown(pad, BTN.LT);
    look.x = camera ? r.x : 0;
    look.y = camera ? 0 - r.y : 0;
    sticks.yaw = camera ? 0 : r.x;
    sticks.lift = camera ? 0 : 0 - r.y;
  }

  _readButtons(pad, now) {
    const held = this.held, primed = this._primed;
    this.fine = isDown(pad, BTN.LB) || isDown(pad, BTN.RB);

    const view = isDown(pad, BTN.VIEW);
    if (!view) this._viewSince = null;
    else if (primed && !held[BTN.VIEW]) this._viewSince = now;
    const reset = this._viewSince !== null && now - this._viewSince >= RESET_HOLD_MS;
    if (reset) this._viewSince = null;

    let fired = 0;   // bit per entry of PRESS
    if (primed) for (let i = 0; i < PRESS.length; i++) if (!held[PRESS[i][0]] && isDown(pad, PRESS[i][0])) fired |= 1 << i;

    // Update the state before calling out, so an action that throws can't fire again every frame.
    for (let i = 0; i < pad.buttons.length; i++) {
      held[i] = isDown(pad, i);
      if (held[i]) this._usedAt = now;
    }
    this._primed = true;

    for (let i = 0; i < PRESS.length; i++) if (fired & (1 << i)) this.onAction(PRESS[i][1]);
    if (reset) this.onAction('reset');
  }
}
