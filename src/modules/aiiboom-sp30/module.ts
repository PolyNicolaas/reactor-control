import { KEYTO } from '../../core/protocol';
import { errorCode, isIdle, parseReplyText } from '../../core/keyto';
import type { DeviceDriver, DeviceSnapshot } from '../../core/types';
import { sp30Safety, DEFAULTS } from './safety';
import { Sp30Sim } from './sim';

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Aiiboom SP30-S6-01 — 30 mm syringe pump with a 6-port rotary shear valve (P/N 806010005).
// The module to read for: a unit that MOVES TO POSITIONS instead of running at a speed. The card's
// setpoints are a target volume in the syringe and a rate; the app turns them into plunger increments.
//
// Sources (docs/manuals/aiiboom-sp30/notes.md): Aiiboom publishes no manual. The user chose to run the
// pump on the Keyto 5A33 manual (G-5AXX-007 v1.3), the same 30 mm design and command set (Cavro-style).
// Every page below is a PDF page of that manual. What our pump really does is a bench check, row by row.
//
// How the app drives it:
// - OEM serial protocol (core/keyto.ts): checksummed frames, and a lost reply is resent with the REPEAT
//   bit so the pump cannot move twice (p. 19–20). 9600 8N1, address 1–15 from the DIP switch (p. 11–12).
// - Drive ON = initialize: N0 (3000 increments per stroke, p. 22) then Z with the waste port as the
//   output port (p. 24). Initializing pushes the plunger to the top, so the syringe's contents go out of
//   that port: the card asks first. Drive OFF and Stop all = T, terminate (p. 31).
// - Syringe volume (setpoint) = absolute plunger position: 0 mL = plunger at the top, full stroke = the
//   syringe's size (a safety setting). Every move is sent with its rate: "V<inc/s>A<position>R" (p. 27–28),
//   because initializing resets the speed to the pump's fast default (p. 27).
// - Valve port (setpoint) = "B<n>R", optimal path to port n (p. 26). The pump refuses a new move while it
//   is still moving (error 15, p. 44): the card shows the refusal, nothing is queued.
// - Polled: status (Q, p. 33), plunger position (?0), valve port (?6), the pump's own speed (?2), step
//   mode (?28) (Table 45, p. 32–33). Flow and "Added to flask" are worked out from the plunger position.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Increments per full stroke in step mode N0 (p. 22, p. 27). The app always initializes in N0. */
export const STROKE = 3000;
/** Speed range in increments per second (V, Table 33, p. 28). */
export const V_MIN = 5;
export const V_MAX = 6000;

const stroke = (s: DeviceSnapshot) => ((s.values.mode ?? 0) === 0 ? STROKE : 24000);

/** mL in the syringe ↔ plunger increments, for a syringe of `ml` mL. */
export const toInc = (volMl: number, ml: number, full = STROKE) => Math.round((volMl / ml) * full);
export const toMl = (inc: number, ml: number, full = STROKE) => (inc / full) * ml;
/** mL/min ↔ increments per second (N0: speed counted in the same 3000 increments per stroke). */
export const rateToV = (mlMin: number, ml: number) => Math.round(((mlMin / 60) * STROKE) / ml);
export const vToRate = (v: number, ml: number) => ((v * ml) / STROKE) * 60;

interface Memory { pos?: number; port?: number; lostInit: number }
const memory = new WeakMap<object, Memory>();

export const sp30: DeviceDriver = {
  model: 'aiiboomSp30',
  displayName: 'Aiiboom SP30 syringe pump',
  source: 'aiiboom-sp30',
  kind: 'Syringe pump',
  protocol: KEYTO,
  serial: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' },
  // A bus unit has no name: any status reply to ?23 (firmware, e.g. "S96 231227106", p. 39) means a pump is there.
  identify: (reply) => /^S\d+ \S+/.test(reply.trim()),
  provides: ['pump', 'dosing', 'syringe-pump'],
  groups: [
    { key: 'plunger', label: 'Syringe', channel: true },
    { key: 'valve', label: 'Valve' },
  ],
  // Every reply is "S<status> <data>". A query's number is its data; Q has no data, so it is the status byte.
  parse: (reply) => {
    const r = parseReplyText(reply);
    if (!r) return undefined;
    if (!r.data) return r.status;
    const n = Number(r.data);
    return Number.isFinite(n) ? n : undefined;
  },
  readings: [
    { key: 'volume', label: 'In syringe', unit: 'mL', chart: true, primary: true, decimals: 3, group: 'plunger' },
    { key: 'flow', label: 'Flow', unit: 'mL/min', chart: true, decimals: 3, group: 'plunger' },
    { key: 'dispensed', label: 'Added to flask', unit: 'mL', decimals: 3, group: 'plunger' },
    // Status byte (Table 6, p. 18–19): 96 idle, 64 busy, low 4 bits an error code. Every poll.
    { key: 'status', label: 'Status byte', unit: 'code', cmd: 'Q', hidden: true, group: 'plunger' },
    { key: 'busy', label: 'Moving', unit: '0/1', hidden: true, group: 'plunger' },
    { key: 'error', label: 'Error code', unit: 'code', hidden: true, group: 'plunger' },
    { key: 'pos', label: 'Plunger position', unit: 'inc', cmd: '?0', hidden: true, group: 'plunger' },
    // Step mode set by N (?28): the app needs N0; recorded so a run shows it.
    { key: 'mode', label: 'Step mode', unit: 'N', cmd: '?28', everyN: 10, hidden: true, group: 'plunger' },
    // 1 while the plunger pushes out of the flask port (what "Dose only while stirring" watches).
    { key: 'running', label: 'Dosing into flask', unit: '0/1', hidden: true, group: 'plunger' },
    { key: 'capacity', label: 'Syringe size', unit: 'mL', hidden: true, group: 'plunger' },
    { key: 'rateMax', label: 'Fastest rate', unit: 'mL/min', hidden: true, group: 'plunger' },
    { key: 'port', label: 'Valve port', unit: '', cmd: '?6', decimals: 0, group: 'valve' },
    { key: 'portCount', label: 'Ports', unit: '', hidden: true, group: 'valve' },
  ],
  setpoints: [
    {
      // Where the plunger should be, as mL held in the syringe: lower it to aspirate, raise it to dispense.
      key: 'volume', label: 'Syringe volume', unit: 'mL', cmd: 'A',
      min: 0, max: 12.5, step: 0.001, decimals: 3, tolerance: 0.002,
      actualKey: 'volume', switchKey: 'drive', maxKey: 'capacity', group: 'plunger',
      band: 0.002, graceS: 3,
    },
    {
      key: 'rate', label: 'Rate', unit: 'mL/min', cmd: 'V', readCmd: '?2',
      min: 0.001, max: 1500, step: 0.001, decimals: 3,
      // V is a whole number of increments per second, so a rate is rounded to the nearest step (≤ 10 % at the slowest).
      tolerance: 0.001, toleranceRel: 0.1, maxKey: 'rateMax', group: 'plunger',
    },
    {
      key: 'port', label: 'Valve port', unit: '', cmd: 'B', readCmd: '?6',
      min: 1, max: 12, step: 1, decimals: 0, tolerance: 0, maxKey: 'portCount', group: 'valve',
    },
  ],
  switches: [
    {
      key: 'drive', label: 'Drive', on: 'Z', off: 'TR', group: 'plunger',
      confirmOn: 'Switching the drive on initializes the pump: the valve homes, then the plunger is pushed to the top, so EVERYTHING in the syringe goes out of the waste port (Safety → Ports and syringe; default port 6). Make sure that port goes to waste, not to the flask.',
    },
  ],
  switchCommand: (sw, on, set) => {
    if (!on) return sw.off;
    // Initialization force by syringe size (Table 18, p. 24): full for ≥ 1 mL, less for small syringes.
    const ml = set.syringeMl ?? DEFAULTS.syringeMl;
    const force = ml >= 1 ? 0 : ml >= 0.25 ? 1 : 2;
    // N0 first: positions and speeds in 3000 increments per stroke (p. 22). Z<force>,<input port>,<output port>
    // (Table 19, p. 24): input left at port 1, output = the waste port, where the syringe is emptied.
    return `N0Z${force},0,${set.wastePort ?? DEFAULTS.wastePort}R`;
  },
  formatSetpoint: (sp, v, { set, intended, snapshot }) => {
    const ml = set.syringeMl ?? DEFAULTS.syringeMl;
    if (sp.key === 'port') return `B${v}R`;
    if ((snapshot.values.mode ?? 0) !== 0) throw new Error(`The pump is in step mode N${snapshot.values.mode}; switch Drive off and on to initialize it in N0 first.`);
    if (sp.key === 'rate') return `V${checkV(v, ml)}R`;
    // volume: every move carries its rate, because initializing resets the pump's speed to its fast default.
    const rate = intended.rate;
    if (rate === undefined) throw new Error('Set a Rate first. After initializing, the pump\'s own speed is its fast default (p. 27), too fast to dose with.');
    const inc = toInc(v, ml);
    if (inc < 0 || inc > STROKE) throw new Error(`${v} mL is outside a ${ml} mL syringe`);
    return `V${checkV(rate, ml)}A${inc}R`;
  },
  readSetpoint: (sp, raw, set) => (sp.key === 'rate' ? vToRate(raw, set.syringeMl ?? DEFAULTS.syringeMl) : raw),
  stopCommands: ['TR'],
  derive: (s, dt, set) => {
    const m = memory.get(s) ?? { lostInit: 0 };
    memory.set(s, m);
    const ml = set.syringeMl ?? DEFAULTS.syringeMl;
    const flask = set.flaskPort ?? DEFAULTS.flaskPort;
    const st = s.values.status;
    s.values.busy = st === undefined ? undefined : isIdle(st) ? 0 : 1;
    s.values.error = st === undefined ? undefined : errorCode(st);
    s.values.capacity = ml;
    s.values.rateMax = vToRate(V_MAX, ml);
    s.values.portCount = set.ports ?? DEFAULTS.ports;
    const full = stroke(s);
    const pos = s.values.pos;
    const port = s.values.port;
    s.values.volume = pos === undefined ? undefined : toMl(pos, ml, full);
    // Flow from the plunger's own position: positive = pushed out of the syringe, negative = drawn in.
    let flow = 0;
    if (pos !== undefined && m.pos !== undefined && dt > 0) flow = ((toMl(m.pos, ml, full) - toMl(pos, ml, full)) / dt) * 60;
    s.values.flow = s.values.busy === 0 && Math.abs(flow) < 1e-9 ? 0 : flow;
    // Added to flask: what was pushed out while the valve was on the flask port at either end of the poll
    // (errs high: a valve turned mid-poll counts as into the flask, so the volume limit stops early).
    if (pos !== undefined && m.pos !== undefined && pos < m.pos && (port === flask || m.port === flask)) {
      s.values.dispensed = (s.values.dispensed ?? 0) + toMl(m.pos - pos, ml, full);
    }
    s.values.dispensed ??= 0;
    // Dosing = the plunger pushing out with the valve on the flask port. Judged on movement, not on "busy":
    // an initialization starts with the valve wherever it was, then turns it to waste before the plunger moves
    // (p. 24). A missing position or port while busy counts as dosing (errs towards the rules acting).
    const onFlask = port === flask || (port === undefined && m.port === flask);
    const pushing = flow > 1e-9 || (pos === undefined && s.values.busy === 1);
    s.values.running = onFlask && pushing ? 1 : 0;
    if (pos !== undefined) m.pos = pos;
    if (port !== undefined) m.port = port;
    // Error 7 while idle on two polls = the pump is no longer initialized (power cycle): the drive is off.
    m.lostInit = s.values.error === 7 && s.values.busy === 0 ? m.lostInit + 1 : 0;
    if (m.lostInit >= 2) s.switches.drive = false;
  },
  safety: sp30Safety,
  simulate: () => new Sp30Sim().transport,
  status: (s) => (s.values.busy === 1 ? 'Pumping' : 'Idle'),
};

function checkV(rateMlMin: number, ml: number): number {
  const v = rateToV(rateMlMin, ml);
  if (v < V_MIN || v > V_MAX) {
    const lo = vToRate(V_MIN, ml);
    const hi = vToRate(V_MAX, ml);
    throw new Error(`A ${ml} mL syringe runs at ${tidy(lo)}–${tidy(hi)} mL/min (the pump's 5–6000 increments/s, p. 28)`);
  }
  return v;
}

const tidy = (v: number) => String(Number(v.toPrecision(3)));
