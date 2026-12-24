// Shared dimensions, limits and palette. Units: metres, radians.

export const ARM = {
  baseHeight: 0.1,   // pedestal top
  shoulderY: 0.42,   // shoulder axis height above floor
  L1: 0.5,           // shoulder -> elbow
  L2: 0.46,          // elbow -> wrist pitch axis
  tcp: 0.245,        // wrist pitch axis -> tool centre point (between finger pads)
  fingerHalfTravel: 0.075, // max half gap between pads
  minTcpY: 0.045,     // keeps fingertips off the floor
};

// name, min, max (radians), start
export const JOINTS = [
  { key: 'yaw',      label: 'Base',     min: -2.97, max: 2.97, start: 0 },
  { key: 'shoulder', label: 'Shoulder', min: -1.5,  max: 1.75, start: 0.55 },
  { key: 'elbow',    label: 'Elbow',    min: 0.05,  max: 2.6,  start: 1.25 },
  { key: 'wrist',    label: 'Wrist',    min: -2.0,  max: 2.0,  start: 1.38 },
  { key: 'roll',     label: 'Roll',     min: -3.05, max: 3.05, start: 0 },
];

export const PALETTE = {
  white: 0xeceae6,
  graphite: 0x2b2d31,
  rubber: 0x18191b,
  accent: 0xff7a30,
  background: 0x050608,     // also the fog
  floor: 0x060709,
  floorDot: 0x7a8596,
  ice: 0xcfe6ff,
  steel: 0xb4bac3,
  recording: 0xff3b3b,      // status ring colours; idle is the accent
  automatic: 0x3f9bff,
  cube: 0x27cfa2,           // 100 mm blocks
  brick: 0x4a9dff,          // 140 mm blocks,
};

export const PHYS = {
  step: 1 / 120,
  maxSteps: 6,
};

export const REPLAY_SPEEDS = [0.5, 1, 2, 4];
