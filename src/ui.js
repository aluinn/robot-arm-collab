import { ARM, JOINTS, REPLAY_SPEEDS as SPEEDS } from './config.js';
import { SHAPES } from './challenge.js';
import { STRUCTURES } from './structures.js';
import { instrument, drawRadar, drawTrace, drawActivity, drawShape, activity, shapeIcon, shortLabel } from './instruments.js';

const DEG = 180 / Math.PI;
const GRIP_MAX_MM = ARM.fingerHalfTravel * 2000;
const MAX_TOWER = 0.68;          // metres: all six blocks stacked, for the meter scale

const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};
// Only touch the DOM when a value actually changed (this runs every frame).
const setText = (e, t) => { if (e._t !== t) { e._t = t; e.textContent = t; } };
const setClass = (e, c, on) => { if (e._c !== undefined && e._c[c] === on) return; (e._c || (e._c = {}))[c] = on; e.classList.toggle(c, on); };
const fmtClock = (steps) => {
  const t = steps / 120;
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
};
const TRACE_EVERY = 0.1, TRACE_N = 120;   // seconds per sample, samples
const VIOLET = '#9b8cff', SKY = '#4a9dff';
const icon = (d) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const fmtTime = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

export class UI {
  constructor({ root, arm, rec, actions }) {
    this.root = root;
    this.arm = arm;
    this.rec = rec;
    this.actions = actions;
    this.rows = [];
    this.dragging = -1;
    this.shape = 'tower';
    this.cards = [];

    this._buildPanel();
    const col = el('div', 'col');
    this.tabs = el('nav', 'tabs');
    this.tabs.setAttribute('role', 'tablist');
    col.append(this.tabs);
    root.append(col);
    this.col = col;
    this._buildControls(col);
    this._buildRecorder(col);
    this._buildAutoBuild(col);
    this._buildChallenge(col);
    this._buildDock();
    this._buildSuccess();
    this.toast = el('div', 'toast');
    this.toast.setAttribute('role', 'status');
    root.append(this.toast);

    // One panel at a time. Phones start with none open so the arm is visible.
    if (!window.matchMedia('(max-width: 760px)').matches) this.showTab(0);
    this.setMode('cartesian');
  }

  /* ---------- main panel ---------- */

  _buildPanel() {
    const { actions, arm } = this;
    const panel = el('section', 'glass panel');
    const seg = el('div', 'seg');
    this.btnCart = el('button', 'on', 'Cartesian');
    this.btnJoint = el('button', '', 'Joints');
    this.btnCart.onclick = () => actions.setMode('cartesian');
    this.btnJoint.onclick = () => actions.setMode('joints');
    seg.append(this.btnCart, this.btnJoint);
    panel.append(seg);

    const head = el('div', 'head', '<b>RA-5</b><span class="status"><i></i><em>Idle</em></span>');
    this.liveEl = head.querySelector('.status');
    this.liveLbl = head.querySelector('em');
    panel.prepend(head);

    // plan view and tool position
    const pos = el('div', 'pos');
    this.radar = instrument(112, 112);
    this.tcp = el('div', 'tcp', '<div><b></b><span>X mm</span></div><div><b></b><span>Y mm</span></div><div><b></b><span>Height mm</span></div>');
    this.tcpVals = [...this.tcp.querySelectorAll('b')];
    pos.append(this.radar.c, this.tcp);
    panel.append(pos);

    this.sliders = el('div', 'sliders');
    JOINTS.forEach((j, i) => this._addRow(j.label, j.min * DEG, j.max * DEG, 0.1, (v) => arm.setJointTarget(i, v / DEG), i));
    this._addRow('Gripper', 0, GRIP_MAX_MM, 0.5, (v) => actions.setGripper(v / 2000), JOINTS.length, true);
    panel.append(this.sliders);

    // tower height, stacked counter and the height of the tool over time
    this.stats = el('div', 'stats', `
      <div class="stat"><span>Tower</span><b class="th">0 mm</b></div>
      <div class="stat"><span>Stacked</span><b class="sk">0</b></div>
      <div class="meter"><i></i></div>
      <div class="stat wide"><span>Tool height</span></div>`);
    this.trace = instrument(248, 58);
    this.traceBuf = new Float32Array(TRACE_N);
    this.traceHead = 0;
    this._drawAt = 0; this._traceAt = 0;
    this.stats.append(this.trace.c);
    this.thEl = this.stats.querySelector('.th');
    this.skEl = this.stats.querySelector('.sk');
    this.meterEl = this.stats.querySelector('.meter i');
    panel.append(this.stats);

    this.root.append(panel);
    this.panel = panel;
  }

  _addRow(label, min, max, step, onInput, i, isGrip = false) {
    const row = el('div', 'row');
    const name = el('span', 'name', label);
    const val = el('span', 'val', '0');
    const input = el('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step;
    input.oninput = () => onInput(parseFloat(input.value));
    input.onpointerdown = () => { this.dragging = i; };
    const end = () => { this.dragging = -1; input.blur(); };
    input.onpointerup = end;
    input.onpointercancel = end;
    row.append(name, val, input);
    this.sliders.append(row);
    this.rows.push({ input, val, isGrip, min, max });
  }

  /* ---------- right column ---------- */

  _tool(parent, label, key, fn, cls = '') {
    const b = el('button', 'tool ' + cls, `${label}<kbd>${key}</kbd>`);
    b.onclick = () => { fn(); b.blur(); };
    parent.append(b);
    return b;
  }

  /** Bottom dock: cameras on the left, view options on the right. */
  _buildDock() {
    const { actions } = this;
    const dock = el('div', 'dock');
    const cams = el('div', 'seg cams');
    this.presetBtns = [['front', 'Front', 1], ['top', 'Top', 2], ['hero', 'Hero', 3]].map(([name, label, k]) => {
      const b = el('button', '', `${label}<kbd>${k}</kbd>`);
      b.onclick = () => { actions.setPreset(name); b.blur(); };
      cams.append(b);
      return { name, b };
    });
    dock.append(cams);
    const tool = (d, label, key, fn) => this._tool(dock, `${icon(d)}<span>${label}</span>`, key, fn);
    this.btnOrbit = tool('M13.5 8a5.5 5.5 0 1 1-1.8-4.1M13.5 1.8v2.7h-2.7', 'Orbit', 'O', actions.toggleOrbit);
    this.btnSound = tool('M2.5 6.2v3.6h2.4L8 12.6V3.4L4.9 6.2zM10.6 5.8a3 3 0 0 1 0 4.4M12.4 4a5.6 5.6 0 0 1 0 8', 'Sound', 'K', actions.toggleSound);
    this.btnQuality = tool('M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6', 'HD', 'G', actions.toggleQuality);
    tool('M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3', 'Clean', 'H', actions.toggleClean);
    tool('M3 3.2v3.4h3.4M3.3 6.4a5.4 5.4 0 1 1-.6 3', 'Reset', 'X', actions.reset);
    this.root.append(dock);
  }

  /** A page of the right column with its tab. Only one is open at a time. */
  _card(cls, title) {
    const i = this.cards.length;
    const tab = el('button', 'tab ' + cls, title);
    tab.setAttribute('role', 'tab');
    const root = el('section', 'card ' + cls);
    root.setAttribute('role', 'tabpanel');
    const body = el('div', 'card-body');
    root.append(body);
    const card = {
      root, body, tab, open: false,
      set: (open) => {
        if (open) for (const c of this.cards) if (c !== card && c.open) this._show(c, false);
        this._show(card, open);
        this.root.classList.toggle('card-open', this.cards.some((c) => c.open));
        // @ts-expect-error untyped JS (checkJs): array spread / ad-hoc property
        if (this.onLayout) this.onLayout();
      },
    };
    this._show(card, false);
    tab.onclick = () => { this.toggleTab(i); tab.blur(); };
    this.tabs.append(tab);
    this.cards.push(card);
    return card;
  }

  _show(card, open) {
    card.open = open;
    card.root.classList.toggle('hidden', !open);
    card.tab.classList.toggle('on', open);
    card.tab.setAttribute('aria-selected', String(open));
  }

  showTab(i) { this.cards[i].set(true); }
  /** Close it if it is the open one. */
  toggleTab(i) { this.cards[i].set(!this.cards[i].open); }
  nextTab() { this.showTab((this.cards.findIndex((c) => c.open) + 1) % this.cards.length); }

  /** Main action of the open tab, for Enter and RT. */
  go() {
    if (this.recCard.open) this.actions.autopilot();
    else if (this.buildCard.open) {
      if (!this.buildKey) this.actions.selectStructure('pyramid');
      this.actions.startBuild();
    } else if (this.chalCard.open) this.actions.startChallenge(this.shape);
  }

  _buildRecorder(col) {
    const { actions } = this;
    const card = this.recCard = this._card('rec', 'Recorder');
    const body = card.body;

    this.stateEl = el('div', 'state idle', '<i></i><b>Idle</b><span class="time">0:00 / 0:00</span>');
    this.stateLbl = this.stateEl.querySelector('b');
    this.timeEl = this.stateEl.querySelector('.time');

    const btns = el('div', 'rec-btns');
    const mk = (cls, label, key, fn) => {
      const b = el('button', cls, `<i></i><span class="lbl">${label}</span><kbd>${key}</kbd>`);
      b.onclick = () => { fn(); b.blur(); };
      btns.append(b);
      return b;
    };
    this.btnRec = mk('rb go rb-rec', 'Record', 'C', actions.record);
    this.btnAuto = mk('rb', 'Autopilot', 'P', () => (this.rec.replaying ? actions.stopReplay() : actions.autopilot()));
    this.btnReset = mk('rb', 'Reset scene', 'X', actions.reset);
    this.lblRec = this.btnRec.querySelector('.lbl');
    this.lblAuto = this.btnAuto.querySelector('.lbl');

    const scrub = el('div', 'scrub');
    this.btnPause = el('button', 'pp', 'Pause');
    this.btnPause.onclick = () => { actions.autopilot(); this.btnPause.blur(); };
    this.scrub = el('input');
    this.scrub.type = 'range'; this.scrub.min = 0; this.scrub.max = 1; this.scrub.step = 1; this.scrub.value = 0;
    this.scrub.oninput = () => actions.seek(parseInt(this.scrub.value, 10));
    this.scrub.onpointerdown = () => { this.scrubbing = true; };
    const endScrub = () => { this.scrubbing = false; this.scrub.blur(); };
    this.scrub.onpointerup = endScrub;
    this.scrub.onpointercancel = endScrub;
    scrub.append(this.btnPause, this.scrub);

    const opts = el('div', 'rec-opts');
    const speed = el('div', 'seg speed');
    this.speedBtns = SPEEDS.map((v) => {
      const b = el('button', '', `${v}×`);
      b.onclick = () => { actions.setSpeed(v); b.blur(); };
      speed.append(b);
      return { v, b };
    });
    this.btnTrail = this._tool(opts, 'Trail', 'T', actions.toggleTrail);
    opts.prepend(speed);

    const io = el('div', 'rec-io');
    const small = (label, fn) => { const b = el('button', 'tool', label); b.onclick = () => { fn(); b.blur(); }; io.append(b); return b; };
    this.btnExport = small('Export', actions.exportJSON);
    const file = el('input');
    file.type = 'file'; file.accept = 'application/json,.json'; file.hidden = true;
    file.onchange = () => { if (file.files[0]) actions.importFile(file.files[0]); file.value = ''; };
    small('Import', () => file.click());
    this.btnClear = small('Clear', actions.clearRecording);
    this.note = el('div', 'note');

    this.heat = instrument(296, 70);
    body.append(this.stateEl, this.heat.c, scrub, btns, opts, io, this.note, file);
    col.append(card.root);
  }

  _buildChallenge(col) {
    const { actions } = this;
    const card = this.chalCard = this._card('chal', 'Challenge');
    const body = card.body;

    this.chalArt = instrument(296, 128);
    const pick = el('div', 'picks two');
    this.shapeBtns = Object.entries(SHAPES).map(([key, s]) => {
      const b = el('button', key === this.shape ? 'pick on' : 'pick', `${shapeIcon(s.slots)}<span>${s.label}</span>`);
      b.onclick = () => { this.setShape(key); b.blur(); };
      pick.append(b);
      return { key, b };
    });

    const btns = el('div', 'chal-btns');
    this.btnStart = el('button', 'rb go', 'Start');
    this.btnStart.onclick = () => { actions.startChallenge(this.shape); this.btnStart.blur(); };
    this.btnStop = el('button', 'rb', 'Cancel');
    this.btnStop.onclick = () => { actions.cancelChallenge(); this.btnStop.blur(); };
    btns.append(this.btnStart, this.btnStop);

    this.chalStats = el('div', 'chal-stats', `
      <div><span>Time</span><b class="ct1">0:00.0</b></div>
      <div><span>Matched</span><b class="cm">–</b></div>
      <div><span>Best</span><b class="cb">–</b></div>`);
    this.ctEl = this.chalStats.querySelector('.ct1');
    this.cmEl = this.chalStats.querySelector('.cm');
    this.cbEl = this.chalStats.querySelector('.cb');
    this.chalNote = el('div', 'note', 'Build the ghost shape with the blocks.');

    body.append(this.chalArt.c, pick, this.chalStats, btns, this.chalNote);
    col.append(card.root);
  }

  _buildAutoBuild(col) {
    const { actions } = this;
    const card = this.buildCard = this._card('build', 'Auto-Build');
    const body = card.body;

    this.buildArt = instrument(296, 150);
    this.buildKey = '';
    const pick = el('div', 'picks');
    this.buildBtns = Object.keys(STRUCTURES).map((key) => {
      const b = el('button', 'pick', `${shapeIcon(STRUCTURES[key].slots)}<span>${shortLabel(key)}</span>`);
      b.onclick = () => { actions.selectStructure(key); b.blur(); };
      pick.append(b);
      return { key, b };
    });

    const btns = el('div', 'chal-btns');
    this.btnBuild = el('button', 'rb go', 'Build it');
    this.btnBuild.onclick = () => { actions.startBuild(); this.btnBuild.blur(); };
    this.btnBuildStop = el('button', 'rb', 'Cancel <kbd class="esc">Esc</kbd>');
    this.btnBuildStop.onclick = () => { actions.cancelBuild(); this.btnBuildStop.blur(); };
    btns.append(this.btnBuild, this.btnBuildStop);

    this.buildProg = el('div', 'bprog', '<i></i>');
    this.buildBar = this.buildProg.firstChild;
    this.buildLine = el('div', 'bline', '<b></b><span></span>');
    this.buildTitle = this.buildLine.querySelector('b');
    this.buildPhase = this.buildLine.querySelector('span');
    this.buildNote = el('div', 'note');

    body.append(this.buildArt.c, pick, this.buildLine, this.buildProg, btns, this.buildNote);
    col.append(card.root);
  }

  /** Key list. The controller column appears while a controller is connected. */
  _buildControls(col) {
    const card = this._card('keys', 'Controls');
    const kb = (keys) => keys.map((k) => `<kbd>${k}</kbd>`).join('');
    const pad = (keys) => keys.map(([label, id]) => `<kbd ${typeof id === 'number' ? 'data-btn' : 'data-pad'}="${id}">${label}</kbd>`).join('');
    const row = ([label, keys, btns = [], mode = '']) =>
      `<div class="krow"${mode && ` data-mode="${mode}"`}><span>${label}</span><span class="k">${kb(keys)}</span><span class="p">${pad(btns)}</span></div>`;
    const group = (title, rows) => `<h3>${title}</h3>${rows.map(row).join('')}`;
    const hint = this.hint = el('div', 'hint');
    hint.innerHTML = `<div class="krow khead"><span></span><span class="k">Keyboard</span><span class="p pads">Controller</span></div>` +
      group('Move', [
        ['Across the table', ['W', 'A', 'S', 'D'], [['L stick', 'left']], 'cartesian'],
        ['Raise / lower', ['R', 'F'], [['R stick \u2195', 'right']], 'cartesian'],
        ['Rotate wrist', ['Q', 'E'], [['R stick \u2194', 'right']], 'cartesian'],
        ['Gripper', ['Space'], [['A', 0]]],
        ['Fine motion', ['Shift'], [['LB', 4], ['RB', 5]]],
        ['Cartesian / Joints', ['M'], [['Y', 3]]],
      ]) +
      group('Run', [
        ['Record / stop', ['C'], [['Menu', 9]]],
        ['Replay / pause', ['P'], [['X', 2]]],
        ['Replay speed', ['[', ']']],
        ['Start open panel', ['Enter'], [['RT', 7]]],
        ['Cancel Auto-Build', ['Esc'], [['B', 1]]],
        ['Reset scene', ['X'], [['Hold View', 8]]],
      ]) +
      group('View', [
        ['Panels', ['4', '5', '6', '7'], [['\u25bc', 13]]],
        ['Cameras', ['1', '2', '3'], [['\u25c0', 14], ['\u25b2', 12], ['\u25b6', 15]]],
        ['Orbit camera', ['Drag'], [['LT', 6], ['R stick', 'right']]],
        ['Clean / show UI', ['H']],
        ['This list', ['/']],
      ]);
    card.body.append(hint);
    col.append(card.root);
    this.padBtns = [...hint.querySelectorAll('[data-btn]')].map((k) => ({ k, i: Number(k.getAttribute('data-btn')) }));
    this.padLeft = hint.querySelector('[data-pad=left]');
    this.padRight = [...hint.querySelectorAll('[data-pad=right]')];
  }

  _buildSuccess() {
    const box = el('div', 'success hidden');
    box.innerHTML = `
      <div class="glass sc">
        <div class="check"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <h2>Challenge complete</h2>
        <div class="stime"></div>
        <div class="ssub"></div>
        <div class="sbtns"><button class="rb again">Again</button><button class="rb close">Done</button></div>
      </div>`;
    box.querySelector('.again').onclick = () => this.actions.startChallenge(this.shape);
    box.querySelector('.close').onclick = () => this.actions.cancelChallenge();
    this.root.append(box);
    this.success = box;
  }

  /* ---------- state setters ---------- */

  setMode(mode) {
    const joints = mode === 'joints';
    this.btnCart.classList.toggle('on', !joints);
    this.btnJoint.classList.toggle('on', joints);
    this.panel.classList.toggle('live', joints);
    this.hint.classList.toggle('joints', joints);
  }

  /** Show the controller column of the key list, only while a controller is connected. */
  setPad(on) { this.hint.classList.toggle('has-pad', on); }

  /** Light up the hint keys that are pressed on the controller. */
  updatePad(pad) {
    if (!pad.connected) return;
    for (const { k, i } of this.padBtns) setClass(k, 'down', !!pad.held[i]);
    const s = pad.sticks;
    setClass(this.padLeft, 'down', s.fwd !== 0 || s.side !== 0);
    const [lift, yaw, look] = this.padRight;
    setClass(lift, 'down', s.lift !== 0);
    setClass(yaw, 'down', s.yaw !== 0);
    setClass(look, 'down', pad.look.x !== 0 || pad.look.y !== 0);
  }

  setOrbit(on) { this.btnOrbit.classList.toggle('active', on); }
  setTrail(on) { this.btnTrail.classList.toggle('active', on); }
  setQuality(q) { this.btnQuality.classList.toggle('active', q === 'high'); }
  setSound(on) { this.btnSound.classList.toggle('active', on); }
  setClean(clean) { this.root.classList.toggle('clean', clean); }
  setPreset(name) { this.presetBtns.forEach(({ name: n, b }) => b.classList.toggle('on', n === name)); }

  notify(text, kind = '') {
    this.note.textContent = text;
    this.note.className = 'note ' + kind;
    this._toast(text, kind);
  }

  /** Short message at the top, readable whichever tab is open. */
  _toast(text, kind) {
    clearTimeout(this._toastTimer);
    this.toast.textContent = text || this.toast.textContent;
    this.toast.className = `toast ${kind} ${text ? 'show' : ''}`;
    if (text) this._toastTimer = setTimeout(() => this.toast.classList.remove('show'), 3200);
  }

  setShape(key) { this.shape = key; this.shapeBtns.forEach((x) => x.b.classList.toggle('on', x.key === key)); }

  setBuildKey(key) { this.buildKey = key || ''; this.buildBtns.forEach((x) => x.b.classList.toggle('on', x.key === key)); }
  buildMsg(text) { this.buildNote.textContent = text; this.buildNote.className = 'note warn'; }

  chalMsg(text) { this.chalNote.textContent = text; }

  showSuccess({ label, time, best, newBest }) {
    const s = this.success;
    s.querySelector('.stime').textContent = fmtTime(time);
    s.querySelector('.ssub').textContent = newBest ? `${label} · new best` : `${label} · best ${fmtTime(best)}`;
    s.classList.remove('hidden');
  }
  hideSuccess() { this.success.classList.add('hidden'); }

  /* ---------- per frame ---------- */

  update(stack, chal, build, blocks) {
    const arm = this.arm, joints = arm.mode === 'joints';

    this.rows.forEach((r, i) => {
      const cur = r.isGrip ? arm.grip.v * 2000 : arm.q[i].v * DEG;
      const tgt = r.isGrip ? arm.grip.t * 2000 : arm.q[i].t * DEG;
      setText(r.val, r.isGrip ? `${cur.toFixed(0)} mm` : `${cur.toFixed(1)}°`);
      if (this.dragging !== i) {
        const v = joints ? tgt : cur;
        if (r.last !== v) { r.last = v; r.input.value = v; r.input.style.setProperty('--p', `${(100 * (v - r.min) / (r.max - r.min)).toFixed(1)}%`); }
      }
    });

    const f = arm.forward();
    setText(this.tcpVals[0], (f.pos.x * 1000).toFixed(0));
    setText(this.tcpVals[1], (f.pos.z * 1000).toFixed(0));
    setText(this.tcpVals[2], (f.pos.y * 1000).toFixed(0));

    setText(this.thEl, `${(stack.height * 1000).toFixed(0)} mm`);
    setText(this.skEl, String(stack.stacked));
    const w = `${Math.min(100, 100 * stack.height / MAX_TOWER).toFixed(0)}%`;
    if (this.meterEl._w !== w) { this.meterEl._w = w; this.meterEl.style.width = w; }

    this._updateRecorder();
    this._updateChallenge(chal);
    this._updateBuild(build);

    const live = this.rec.recording ? 'rec' : this.rec.replaying || build.running ? 'auto' : 'idle';
    setText(this.liveLbl, this.rec.recording ? 'Recording' : this.rec.replaying ? 'Autopilot' : build.running ? 'Building' : 'Ready');
    if (this._live !== live) { this._live = live; this.liveEl.className = `status ${live}`; }

    // instruments: 20 redraws a second are plenty
    const now = performance.now() / 1000;
    if (now - this._traceAt >= TRACE_EVERY) {
      if (!this._traceAt) this.traceBuf.fill(f.pos.y);
      this._traceAt = now;
      this.traceBuf[this.traceHead] = f.pos.y;
      this.traceHead = (this.traceHead + 1) % TRACE_N;
    }
    if (now - this._drawAt >= 0.05) { this._drawAt = now; this._drawInstruments(f, blocks, chal, build); }
  }

  _drawInstruments(f, blocks, chal, build) {
    drawRadar(this.radar, this.arm, f.pos, blocks);
    drawTrace(this.trace, this.traceBuf, this.traceHead, 0.85);
    if (this.recCard.open) {
      const r = this.rec, steps = r.recording ? r.step : r.totalSteps;
      if (!r.data || !steps) { this._levels = null; this._levelsKey = null; }
      else if (this._levelsKey !== r.data.snapshot || this._levelsSteps !== steps) {
        this._levelsKey = r.data.snapshot; this._levelsSteps = steps;
        this._levels = activity(r.data.events, steps);
      }
      drawActivity(this.heat, this._levels, r.recording ? 1 : r.step / Math.max(1, steps));
    }
    if (this.buildCard.open) {
      const s = STRUCTURES[this.buildKey];
      drawShape(this.buildArt, s && s.slots, build.state === 'idle' ? null : build.filled, build.running ? build.index : -1, VIOLET);
    }
    if (this.chalCard.open) {
      drawShape(this.chalArt, SHAPES[this.shape].slots, chal.active ? chal.slots.map((x) => x.matched) : null, -1, SKY);
    }
  }

  _updateRecorder() {
    const r = this.rec;
    const rec = r.recording, rep = r.replaying;
    const label = rec ? 'Recording' : rep ? (r.paused ? 'Paused' : 'Replaying') : 'Idle';
    const kind = rec ? 'rec' : rep ? 'play' : 'idle';
    if (this.stateEl._k !== kind) { this.stateEl._k = kind; this.stateEl.className = 'state ' + kind; }
    setText(this.stateLbl, label);
    const total = rec ? r.step : r.totalSteps;
    const clock = `${fmtClock(r.step)} / ${fmtClock(total)}`;
    setText(this.timeEl, clock);

    setClass(this.btnRec, 'on', rec);
    setClass(this.recCard.tab, 'running', rec || rep);
    setText(this.lblRec, rec ? 'Stop' : 'Record');
    this.btnRec.disabled = rep;
    this.btnAuto.disabled = rec || !r.hasData;
    setText(this.lblAuto, rep ? 'Stop' : 'Autopilot');

    this.btnPause.style.visibility = rep ? 'visible' : 'hidden';
    setText(this.btnPause, r.paused ? 'Play' : 'Pause');

    this.scrub.disabled = rec || !r.hasData;
    const max = Math.max(1, total);
    if (this.scrub._max !== max) { this.scrub._max = max; this.scrub.max = max; }
    if (!this.scrubbing && this.scrub._v !== r.step) { this.scrub._v = r.step; this.scrub.value = r.step; }
    const p = `${(100 * r.step / max).toFixed(1)}%`;
    if (this.scrub._p !== p) { this.scrub._p = p; this.scrub.style.setProperty('--p', p); }

    this.speedBtns.forEach(({ v, b }) => setClass(b, 'on', v === r.speed));
    this.btnExport.disabled = !r.hasData;
    this.btnClear.disabled = !r.hasData || rec || rep;
  }

  _updateBuild(a) {
    const running = a.running, rep = this.rec.replaying, has = !!this.buildKey;
    this.btnBuild.disabled = running || !has || rep;
    this.btnBuildStop.disabled = !running;
    for (const { b } of this.buildBtns) b.disabled = running;
    const n = a.total, k = a.index;
    let title = '', phase = '', frac = 0;
    if (running) {
      title = `Block ${Math.min(n, k + 1)} of ${n}`; phase = a.phase;
      frac = a.filled.filter(Boolean).length / Math.max(1, n);
    } else if (a.state === 'done') {
      title = 'Complete'; phase = `built in ${fmtTime(a.time)}`; frac = 1;
    } else if (a.state === 'failed' || a.state === 'cancelled') {
      title = a.state === 'failed' ? 'Stopped' : 'Cancelled'; phase = a.message;
      frac = a.filled.filter(Boolean).length / Math.max(1, n);
    }
    setText(this.buildTitle, title);
    setText(this.buildPhase, phase);
    const w = `${(frac * 100).toFixed(0)}%`;
    if (this.buildBar._w !== w) { this.buildBar._w = w; this.buildBar.style.width = w; }
    setClass(this.buildCard.tab, 'running', running);
    setClass(this.buildCard.tab, 'complete', a.state === 'done');
    setClass(this.buildNote, 'err', a.state === 'failed');
    if (a.state === 'failed') setText(this.buildNote, a.message);
    this.panel.classList.toggle('locked', rep || running);
  }

  _updateChallenge(c) {
    const active = c.active;
    this.btnStop.disabled = !active;
    setText(this.btnStart, active ? 'Restart' : 'Start');
    setText(this.ctEl, fmtTime(c.time));
    setText(this.cmEl, active ? `${c.matched}/${c.total}` : '–');
    const best = c.bestTime;
    setText(this.cbEl, best === undefined ? '–' : fmtTime(best));
    setClass(this.chalCard.tab, 'running', active && !c.done);
    setClass(this.chalCard.tab, 'complete', c.done);
  }
}
