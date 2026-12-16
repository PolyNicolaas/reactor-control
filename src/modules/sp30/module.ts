import { SYRINGE_OEM } from '../../core/protocol';
import { errorCode, isIdle, parseReplyText } from '../../core/syringeOem';
import type { DeviceDriver, DeviceSnapshot, SetpointContext } from '../../core/types';
import { sp30Safety, DEFAULTS } from './safety';
import { Sp30Sim } from './sim';

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// SP30-S6-01 — 30 mm syringe pump with a 6-port rotary shear valve (P/N 806010005).
// The module to read for: a unit that MOVES TO POSITIONS instead of running at a speed, and jobs the unit
// runs by itself (a dose, a purge: the syringe refilled as often as needed) started from one switch.
//
// Sources (docs/manuals/sp30/notes.md): the SP30-Sn Series Manual (2026.08 V1.0;
// "p." = its page numbers, which are also the PDF pages) and bench-measured speeds from FlowPro, an app developed
// in-house by Elexan, the supplier (not by the pump's maker). The SP30's commands are its own. "Keyto p." = the
// 5A33 manual of Keyto, an unrelated maker, read only where the SP30 manual says nothing (REPEAT bit, 255-byte limit).
// Bench 2026-12-09: our pump answers on DB15 pins 11/12 at 9600 8N1 in OEM framing, firmware SP30SXH0.3V1.2.2_STD_6.
//
// How the app drives it:
// - OEM serial protocol (core/syringeOem.ts): checksummed frames, and a lost reply is resent with the REPEAT
//   bit so the pump should not run a command twice (Keyto p. 19–20; still to check on the SP30). Address 1–15 = dial 0–E (p. 9).
// - Drive ON = initialize: Z with the waste port as the output port (p. 23), THEN N0 (3000 increments
//   per stroke, p. 22): the pump refuses N before it is initialized (confirmed by Elexan). The syringe is
//   emptied through the output port, so the card asks first. OFF and Stop all = T (p. 31).
// - PURGE and DOSE (switches): the card keeps Purge volume, Dose, Dose rate and Fill rate (local setpoints:
//   nothing is sent when they are set). Switching one on sends the whole job as ONE command string that
//   the pump runs by itself, with the loop commands g…G (p. 29):
//     per stroke  B<reagent> V<fill> A<n> M200  B<to> V<push> A0 M200
//   full strokes in a loop, then one part stroke for the rest. Purge pushes to the waste port at the fill
//   rate (fills the reagent line and syringe, no air); Dose pushes to the flask port at the dose rate.
//   The switch turns itself off when the pump is idle again. G0 is never sent (Keyto p. 30: loop forever;
//   the SP30 counts 1–4294967295, p. 29).
//   If the Pi or the link fails, the pump finishes the job (each move ends by itself); the Status reading
//   rule keeps sending T until the pump answers.
// - PAUSE (D72) sends T: the pump stops where it is and the job stays open (its switch stays on), so
//   manual moves, the valve and Empty to waste work while paused. RESUME builds the rest of the job from what
//   the pump and the counters show NOW: whatever is in the syringe goes to the job's port first, then
//   fresh strokes for what is left (Left on the card). Fixes made while paused are therefore taken into account.
// - START OVER (D72): stop, end any job, zero every counter and initialize again (empties to waste).
// - Manual moves: Syringe volume = absolute plunger position in mL ("A", p. 24), at the fill rate when
//   drawing in and the dose rate when pushing out; Valve port = "B<n>R", shortest path (p. 28). The pump
//   refuses a move while it moves (error 15): the card shows the refusal.
// - Speed: V, 5–6000 (p. 26). In N0, the mode the app uses, V counts position increments: 3000 per stroke,
//   V = mL/min ÷ 60 × 3000 ÷ syringe mL (D71: the manual's 12,000 per stroke, D70, was measured in N2 and ran
//   our pump about 4× too fast). The Speed check reading compares the plunger's measured speed with the set
//   rate on every move, so a wrong scale shows on the card.
// - Polled: Q (status, p. 31), ? (plunger position), ?6 (valve port), ?2 (top speed), ?28 (step mode)
//   (report commands, p. 21). Flow, Added to flask and Dosed are worked out from the plunger position and port.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

import { PULSES_PER_STROKE, STROKE, V_MAX, V_MIN } from './constants';
export { PULSES_PER_STROKE, STROKE, V_MAX, V_MIN };
/** Loop count cap (G, p. 29 allows 1–4294967295; kept at 48000); 0 is never sent. */
export const MAX_LOOPS = 48000;
/** Pause after each plunger move before the valve turns, to let the pressure settle (M, p. 30). */
export const SETTLE_MS = 200;
/** Pause between turning to waste and emptying, longer than one poll (Empty to waste). */
export const EMPTY_PAUSE_MS = 1500;

const stroke = (s: DeviceSnapshot) => ((s.values.mode ?? 0) === 0 ? STROKE : 24000);

/** mL in the syringe ↔ plunger increments, for a syringe of `ml` mL. */
export const toInc = (volMl: number, ml: number, full = STROKE) => Math.round((volMl / ml) * full);
export const toMl = (inc: number, ml: number, full = STROKE) => (inc / full) * ml;
/** mL/min ↔ V per second: a full syringe is PULSES_PER_STROKE (N0). */
export const rateToV = (mlMin: number, ml: number) => Math.round(((mlMin / 60) * PULSES_PER_STROKE) / ml);
export const vToRate = (v: number, ml: number) => ((v * ml) / PULSES_PER_STROKE) * 60;

export interface TransferPlan {
  cmd: string;
  /** Full strokes, then one part stroke of `rest` increments (0 = none). */
  full: number;
  rest: number;
  /** What the plan actually moves (whole increments), mL. */
  ml: number;
}

/**
 * One command string that moves `volumeMl` from the `fromPort` to the `toPort`: fill, push, repeat.
 * The syringe must be empty at the start; it is empty at the end, with the valve on `toPort`.
 */
export function planTransfer(o: { volumeMl: number; syringeMl: number; fillRate: number; pushRate: number; fromPort: number; toPort: number; what?: string }): TransferPlan {
  const what = o.what ?? 'A transfer';
  const total = toInc(o.volumeMl, o.syringeMl);
  if (total < 1) throw new Error(`${what} of ${o.volumeMl} mL is less than one plunger step of a ${o.syringeMl} mL syringe (${tidy(o.syringeMl / STROKE)} mL)`);
  if (o.fromPort === o.toPort) throw new Error(`${what} would draw from and push to the same port (${o.fromPort})`);
  const fillV = checkV(o.fillRate, o.syringeMl, 'Fill rate');
  const pushV = checkV(o.pushRate, o.syringeMl, o.what === 'Purge' ? 'Fill rate' : 'Dose rate');
  const full = Math.floor(total / STROKE);
  const rest = total - full * STROKE;
  if (full > MAX_LOOPS) throw new Error(`That needs ${full} strokes; the pump loops at most ${MAX_LOOPS} times`);
  const one = (n: number) => `B${o.fromPort}V${fillV}A${n}M${SETTLE_MS}B${o.toPort}V${pushV}A0M${SETTLE_MS}`;
  let cmd = '';
  if (full === 1) cmd += one(STROKE);
  else if (full > 1) cmd += `g${one(STROKE)}G${full}`; // full ≥ 2, never G0
  if (rest > 0) cmd += one(rest);
  cmd += 'R';
  if (cmd.length > 250) throw new Error('Command too long for the pump (at most 255 bytes)');
  return { cmd, full, rest, ml: toMl(total, o.syringeMl) };
}

/** What every job (dose, purge) needs before it starts. */
function readyForJob(job: string, { snapshot }: SetpointContext): void {
  if (!snapshot.switches.drive) throw new Error(`Switch Drive on first: the pump must be initialized before a ${job}.`);
  if (snapshot.switches.dose || snapshot.switches.purge) throw new Error(snapshot.values.paused === 1 ? 'A dose or purge is paused: Resume it, or switch it off first.' : 'A dose or purge is already running.');
  if ((snapshot.values.mode ?? 0) !== 0) throw new Error(`The pump is in step mode N${snapshot.values.mode}; switch Drive off and on to initialize it in N0 first.`);
  if (snapshot.values.busy === 1) throw new Error('The pump is still moving; wait for it to stop.');
  if ((snapshot.values.pos ?? 0) > 1) {
    throw new Error(`The syringe still holds ${(snapshot.values.volume ?? 0).toFixed(3)} mL. Empty it first (Valve port → waste, Syringe volume → 0), so only fresh reagent is moved.`);
  }
}

interface Memory {
  pos?: number;
  port?: number;
  lostInit: number;
  /** Port the last push was seen on (undefined = the last movement was a draw, or none yet). */
  pushedOn?: number;
  purgeStart?: number;
  /** Measured ÷ set speed, last few clean samples. */
  ratios: number[];
  speed?: number;
  lastFlow?: number;
  /** The job running (dose or purge), started at that switch's turning on. */
  job?: 'dose' | 'purge';
  doseStart?: number;
  seenBusy: boolean;
  jobPolls: number;
}
const memory = new WeakMap<object, Memory>();
/** How many clean polls the Speed check takes the median of. */
const RATIO_SAMPLES = 3;
const JOBS = ['dose', 'purge'] as const;

export const sp30: DeviceDriver = {
  model: 'sp30',
  displayName: 'SP30 syringe pump',
  source: 'sp30',
  kind: 'Syringe pump',
  protocol: SYRINGE_OEM,
  serial: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' },
  // A bus unit has no name: any status reply to ?23 (firmware, e.g. "S96 SP30SXH0.3V1.2.2_STD_6") means a pump is there.
  identify: (reply) => /^S\d+ \S+/.test(reply.trim()),
  provides: ['pump', 'dosing', 'syringe-pump'],
  groups: [
    // Programs (D74): one role for the whole pump; it doses by itself (Dose switch ends when the dose is in).
    { key: 'dose', label: 'Dose', channel: true, kind: 'syringe-pump', dose: { volume: 'dose', rate: 'doseRate', switch: 'dose' } },
    { key: 'purge', label: 'Purge', partOf: 'dose' },
    // One section for the hardware: the valve picture (with the syringe), the drive and the manual moves (D72).
    { key: 'plunger', label: 'Syringe and valve', partOf: 'dose' },
  ],
  views: [{ kind: 'rotaryValve', group: 'plunger' }],
  // Every reply is "S<status> <data>". A query's number is its data; Q has no data, so it is the status byte.
  parse: (reply) => {
    const r = parseReplyText(reply);
    if (!r) return undefined;
    if (!r.data) return r.status;
    const n = Number(r.data);
    return Number.isFinite(n) ? n : undefined;
  },
  readings: [
    { key: 'doseDone', label: 'Dosed', unit: 'mL', chart: true, primary: true, decimals: 3, group: 'dose' },
    { key: 'doseLeft', label: 'Left', unit: 'mL', decimals: 3, group: 'dose' },
    { key: 'dispensed', label: 'Added to flask', unit: 'mL', decimals: 3, group: 'dose' },
    // Purge progress: mL pushed out of the waste port since Purge was last switched on.
    { key: 'purged', label: 'Purged', unit: 'mL', decimals: 3, group: 'purge' },
    { key: 'purgeLeft', label: 'Left', unit: 'mL', decimals: 3, group: 'purge' },
    { key: 'toWaste', label: 'Sent to waste', unit: 'mL', decimals: 3, hidden: true, group: 'purge' },
    { key: 'volume', label: 'In syringe', unit: 'mL', chart: true, decimals: 3, group: 'plunger' },
    { key: 'flow', label: 'Flow', unit: 'mL/min', chart: true, decimals: 3, group: 'plunger' },
    // Measured plunger speed ÷ the speed set (×1.00 = the rate scale is right). Median of clean polls.
    { key: 'speedRatio', label: 'Speed check', unit: '× set', decimals: 2, group: 'plunger' },
    // Status byte (p. 31–32): 96 idle, 64 busy, low 4 bits an error code. Every poll.
    { key: 'status', label: 'Status byte', unit: 'code', cmd: 'Q', hidden: true, group: 'plunger' },
    { key: 'busy', label: 'Moving', unit: '0/1', hidden: true, group: 'plunger' },
    { key: 'error', label: 'Error code', unit: 'code', hidden: true, group: 'plunger' },
    // Absolute plunger position: "?" (p. 21). ("?0" is not a report command; on our pump it answered 96.)
    { key: 'pos', label: 'Plunger position', unit: 'inc', cmd: '?', hidden: true, group: 'plunger' },
    // The pump's speed now (V, ?2): the fill speed while filling, the push speed while pushing.
    { key: 'speed', label: 'Pump speed', unit: 'pulses/s', cmd: '?2', hidden: true, group: 'plunger' },
    { key: 'pumpRate', label: 'Pump speed', unit: 'mL/min', hidden: true, group: 'plunger' },
    { key: 'mode', label: 'Step mode', unit: 'N', cmd: '?28', everyN: 10, hidden: true, group: 'plunger' },
    // 1 while the plunger pushes out of the flask port (what "Dose only while stirring" watches).
    { key: 'running', label: 'Dosing into flask', unit: '0/1', hidden: true, group: 'dose' },
    { key: 'capacity', label: 'Syringe size', unit: 'mL', hidden: true, group: 'plunger' },
    { key: 'rateMax', label: 'Fastest rate', unit: 'mL/min', hidden: true, group: 'plunger' },
    // The valve picture shows the port; the number is still polled and recorded.
    { key: 'port', label: 'Valve port', unit: '', cmd: '?6', decimals: 0, hidden: true, group: 'plunger' },
    { key: 'portCount', label: 'Ports', unit: '', hidden: true, group: 'plunger' },
    // 1 while a dose or purge is paused (Pause, D72).
    { key: 'paused', label: 'Paused', unit: '0/1', hidden: true, group: 'dose' },
  ],
  setpoints: [
    { key: 'dose', label: 'Dose', unit: 'mL', cmd: 'dose', local: true, min: 0.001, max: 1000, step: 0.001, decimals: 3, tolerance: 0, group: 'dose' },
    { key: 'doseRate', label: 'Dose rate', unit: 'mL/min', cmd: 'doseRate', local: true, min: 0.001, max: 1500, step: 0.001, decimals: 3, tolerance: 0, maxKey: 'rateMax', group: 'dose' },
    { key: 'fillRate', label: 'Fill rate', unit: 'mL/min', cmd: 'fillRate', local: true, min: 0.001, max: 1500, step: 0.001, decimals: 3, tolerance: 0, maxKey: 'rateMax', group: 'dose' },
    { key: 'purgeMl', label: 'Purge volume', unit: 'mL', cmd: 'purgeMl', local: true, min: 0.001, max: 1000, step: 0.001, decimals: 3, tolerance: 0, group: 'purge' },
    {
      // Manual move: where the plunger should be, as mL held in the syringe.
      key: 'volume', label: 'Syringe volume', unit: 'mL', cmd: 'A',
      min: 0, max: 12.5, step: 0.001, decimals: 3, tolerance: 0.002,
      actualKey: 'volume', switchKey: 'drive', maxKey: 'capacity', group: 'plunger',
      band: 0.002, graceS: 3,
    },
    {
      // Set by tapping a port on the valve picture (no row on the card).
      // Turned by jobs and by initializing too: a change read back is not a person's change (movesByItself).
      key: 'port', label: 'Valve port', unit: '', cmd: 'B', readCmd: '?6', hidden: true, movesByItself: true,
      min: 1, max: 12, step: 1, decimals: 0, tolerance: 0, maxKey: 'portCount', group: 'plunger',
    },
  ],
  switches: [
    {
      key: 'dose', label: 'Dose', on: 'dose', off: 'TR', group: 'dose',
      doneText: 'Dose finished',
      confirmOn: 'Start the dose? The pump draws from the reagent port and pushes into the flask port at the dose rate, refilling until the whole dose is in (Safety → Ports and syringe shows the ports).',
    },
    {
      key: 'purge', label: 'Purge', on: 'purge', off: 'TR', group: 'purge',
      doneText: 'Purge finished',
      confirmOn: 'Start the purge? The pump draws from the reagent port and pushes to the WASTE port at the fill rate until the purge volume has gone through, filling the reagent line and the syringe without air. Make sure the waste port goes to a waste container.',
    },
    {
      key: 'drive', label: 'Drive', on: 'Z', off: 'TR', group: 'plunger',
      confirmOn: 'Switching the drive on initializes the pump: the valve homes, then the plunger is pushed to the top, so EVERYTHING in the syringe goes out of the waste port (Safety → Ports and syringe; default port 6). Make sure that port goes to waste, not to the flask.',
    },
  ],
  actions: [
    {
      // Push the syringe out to waste at the fill rate (or dose rate), leaving it empty for a dose or purge.
      key: 'empty', label: 'Empty to waste', group: 'plunger',
      shownWhen: (s) => !jobRunning(s),
      confirm: 'Push everything in the syringe out of the waste port (Safety → Ports and syringe; default port 6)? Make sure that port goes to waste.',
      logText: 'Syringe emptied to waste',
      command: ({ set, intended, snapshot }) => {
        if (jobRunning(snapshot)) throw new Error('A dose or purge is running: Pause it first.');
        if (!snapshot.switches.drive) throw new Error('Switch Drive on first (initializing also empties the syringe to waste).');
        if (snapshot.values.busy === 1) throw new Error('The pump is still moving; wait for it to stop.');
        const ml = syringe(set);
        const rate = intended.fillRate ?? intended.doseRate;
        if (rate === undefined) throw new Error('Set a Fill rate first: the syringe is emptied at it.');
        // Pause after the valve turns, so a poll (about every second) sees the valve on waste before the
        // plunger moves; otherwise a push seen across the turn would be counted as into the flask (errs high).
        return `B${set.wastePort ?? DEFAULTS.wastePort}M${EMPTY_PAUSE_MS}V${checkV(rate, ml, 'Fill rate')}A0R`;
      },
    },
    {
      // The app's own counters; nothing is sent to the pump.
      key: 'zero', label: 'Zero counters', group: 'dose', blockedBy: ['dose'],
      shownWhen: (s) => !s.switches.dose,
      logText: 'Dosed and Added to flask set to 0',
      apply: (s) => {
        s.values.dispensed = 0;
        s.values.doseDone = 0;
        s.values.doseLeft = s.setpoints.dose;
      },
    },
    ...JOBS.flatMap((job) => [
      {
        key: `pause_${job}`, label: 'Pause', group: job, primary: 'warn' as const, pauses: job,
        shownWhen: (s: DeviceSnapshot) => !!s.switches[job] && s.values.paused !== 1,
        logText: `${job === 'dose' ? 'Dose' : 'Purge'} paused`,
        // T stops the plunger where it is (a valve turn finishes first, p. 31). The job stays open.
        command: () => 'TR',
        apply: (s: DeviceSnapshot) => { s.values.paused = 1; },
      },
      {
        key: `resume_${job}`, label: 'Resume', group: job, primary: 'go' as const, resumes: job,
        shownWhen: (s: DeviceSnapshot) => !!s.switches[job] && s.values.paused === 1,
        confirm: `Resume the ${job}? Whatever is in the syringe now goes out of the ${job === 'dose' ? 'FLASK' : 'waste'} port first, then the pump refills from the reagent port for the rest (Left).`,
        logText: `${job === 'dose' ? 'Dose' : 'Purge'} resumed`,
        command: (ctx: SetpointContext) => resumeCommand(job, ctx),
        apply: (s: DeviceSnapshot) => {
          s.values.paused = 0;
          const m = memory.get(s);
          if (m) {
            m.seenBusy = false;
            m.jobPolls = 0;
          }
        },
      },
    ]),
    {
      // After a stop or a mess: back to a known state in one go.
      key: 'startOver', label: 'Start over', group: 'plunger', lockedOutWith: 'drive',
      shownWhen: (s) => !jobRunning(s),
      confirm: 'Start over? This stops the pump, ends any dose or purge, sets Dosed, Added to flask and Purged to 0, and initializes the pump again: EVERYTHING in the syringe goes out of the waste port (Safety → Ports and syringe; default port 6). Your dose, rates and purge volume are kept.',
      logText: 'Started over: pump stopped, counters zeroed, initializing',
      command: ({ set }) => {
        syringe(set);
        return ['TR', initCommand(set)];
      },
      apply: (s) => {
        s.switches.dose = false;
        s.switches.purge = false;
        s.switches.drive = true;
        s.values.paused = 0;
        s.values.dispensed = 0;
        s.values.toWaste = 0;
        s.values.doseDone = 0;
        s.values.purged = 0;
        s.values.doseLeft = s.setpoints.dose;
        s.values.purgeLeft = s.setpoints.purgeMl;
        const m = memory.get(s);
        if (m) {
          m.job = undefined;
          m.doseStart = undefined;
          m.purgeStart = undefined;
          m.pushedOn = undefined;
        }
      },
    },
  ],
  switchCommand: (sw, on, ctx) => {
    if (!on) return sw.off;
    const { set, intended } = ctx;
    const ml = syringe(set);
    const reagent = set.reagentPort ?? DEFAULTS.reagentPort;
    if (sw.key === 'drive') return initCommand(set);
    if (sw.key === 'purge') {
      readyForJob('purge', ctx);
      const vol = intended.purgeMl;
      const fill = intended.fillRate;
      if (vol === undefined) throw new Error('Set a Purge volume (mL) first: enough to fill the reagent line and the syringe, plus some.');
      if (fill === undefined) throw new Error('Set a Fill rate (mL/min) first: the purge draws and pushes at it.');
      return planTransfer({ what: 'Purge', volumeMl: vol, syringeMl: ml, fillRate: fill, pushRate: fill, fromPort: reagent, toPort: set.wastePort ?? DEFAULTS.wastePort }).cmd;
    }
    // Dose
    readyForJob('dose', ctx);
    const dose = intended.dose;
    const doseRate = intended.doseRate;
    if (dose === undefined) throw new Error('Set a Dose (mL) first.');
    if (doseRate === undefined) throw new Error('Set a Dose rate (mL/min) first.');
    return planTransfer({
      what: 'A dose', volumeMl: dose, syringeMl: ml,
      fillRate: intended.fillRate ?? doseRate, pushRate: doseRate,
      fromPort: reagent, toPort: set.flaskPort ?? DEFAULTS.flaskPort,
    }).cmd;
  },
  formatSetpoint: (sp, v, { set, intended, snapshot }) => {
    if (jobRunning(snapshot)) throw new Error('A dose or purge is running: Pause it (or switch it off) first.');
    if (sp.key === 'port') return `B${v}R`;
    const ml = syringe(set);
    if ((snapshot.values.mode ?? 0) !== 0) throw new Error(`The pump is in step mode N${snapshot.values.mode}; switch Drive off and on to initialize it in N0 first.`);
    // volume: drawing in at the fill rate, pushing out at the dose rate. Every move carries its speed, because
    // initializing resets the pump's speed to its default, 1400 pulses/s (p. 26).
    const inc = toInc(v, ml);
    if (inc < 0 || inc > STROKE) throw new Error(`${v} mL is outside a ${ml} mL syringe`);
    const drawing = inc > (snapshot.values.pos ?? 0);
    const rate = drawing ? (intended.fillRate ?? intended.doseRate) : intended.doseRate;
    if (rate === undefined) throw new Error(`Set a ${drawing ? 'Fill rate (or Dose rate)' : 'Dose rate'} first. After initializing, the pump's own speed is its fast default (1400 pulses/s), too fast to dose with.`);
    return `V${checkV(rate, ml, drawing ? 'Fill rate' : 'Dose rate')}A${inc}R`;
  },
  stopCommands: ['TR'],
  derive: (s, dt, set) => {
    const m = memory.get(s) ?? { lostInit: 0, seenBusy: false, jobPolls: 0, ratios: [] };
    memory.set(s, m);
    // Syringe size not set yet: positions are known, volumes are not (nothing can move until it is set).
    const known = (set.syringeMl ?? 0) > 0;
    const ml = known ? set.syringeMl : 1;
    const flask = set.flaskPort ?? DEFAULTS.flaskPort;
    const st = s.values.status;
    s.values.busy = st === undefined ? undefined : isIdle(st) ? 0 : 1;
    s.values.error = st === undefined ? undefined : errorCode(st);
    s.values.capacity = known ? ml : undefined;
    s.values.rateMax = known ? vToRate(V_MAX, ml) : undefined;
    s.values.portCount = set.ports ?? DEFAULTS.ports;
    s.values.pumpRate = s.values.speed === undefined || !known ? undefined : vToRate(s.values.speed, ml);
    const full = stroke(s);
    const pos = s.values.pos;
    const port = s.values.port;
    s.values.volume = pos === undefined || !known ? undefined : toMl(pos, ml, full);
    // Flow from the plunger's own position: positive = pushed out of the syringe, negative = drawn in.
    let flow = 0;
    if (known && pos !== undefined && m.pos !== undefined && dt > 0) flow = ((toMl(m.pos, ml, full) - toMl(pos, ml, full)) / dt) * 60;
    s.values.flow = !known ? undefined : s.values.busy === 0 && Math.abs(flow) < 1e-9 ? 0 : flow;
    // Added to flask (and Sent to waste, the same way), erring high so the volume limit stops early:
    // - pushed out while the valve was on that port at either end of the poll;
    // - a refill seen right after the plunger was PUSHING on that port: a job ends every stroke at 0 before it
    //   refills, so the rest of that stroke went out there; and if the valve is back on that port with the
    //   plunger below the top, the new stroke has already started pushing from a full syringe.
    //   (Only after a push: drawing back through a port is not pushing anything out of it.)
    s.values.dispensed ??= 0;
    s.values.toWaste ??= 0;
    const waste = set.wastePort ?? DEFAULTS.wastePort;
    if (known && pos !== undefined && m.pos !== undefined) {
      const add = (target: number, ml_: number) => {
        if (target === flask) s.values.dispensed! += ml_;
        else if (target === waste) s.values.toWaste! += ml_;
      };
      if (pos < m.pos) {
        // Pushing: count it on the flask port first (errs high), else on the waste port.
        const on = port === flask || m.port === flask ? flask : port === waste || m.port === waste ? waste : port ?? m.port;
        if (on !== undefined) add(on, toMl(m.pos - pos, ml, full));
        m.pushedOn = on;
      } else if (pos > m.pos) {
        if (m.pushedOn !== undefined && m.port === m.pushedOn && m.pos > 0) {
          add(m.pushedOn, toMl(m.pos, ml, full));
          if (port === m.pushedOn && pos < full) add(m.pushedOn, toMl(full - pos, ml, full));
        }
        m.pushedOn = undefined;
      }
    }
    // Speed check: |measured flow| ÷ the rate the pump's own V stands for, on polls where the plunger moved
    // the whole time at one speed (moving now and last poll, same direction, same V).
    if (known && pos !== undefined && m.pos !== undefined && s.values.busy === 1 && s.values.speed !== undefined && s.values.speed === m.speed) {
      const set_ = vToRate(s.values.speed, ml);
      const lastFlow = m.lastFlow ?? 0;
      if (Math.abs(flow) > 1e-9 && Math.sign(flow) === Math.sign(lastFlow) && set_ > 0) {
        m.ratios.push(Math.abs(flow) / set_);
        if (m.ratios.length > RATIO_SAMPLES) m.ratios.shift();
        if (m.ratios.length === RATIO_SAMPLES) s.values.speedRatio = [...m.ratios].sort((a, b) => a - b)[1];
      }
    }
    m.lastFlow = flow;
    m.speed = s.values.speed;
    // Dosing into the flask = the plunger pushing out with the valve on the flask port (judged on movement:
    // an initialization starts wherever the valve was). A missing position or port while busy counts.
    const onFlask = port === flask || (port === undefined && m.port === flask);
    const pushing = flow > 1e-9 || (pos === undefined && s.values.busy === 1);
    s.values.running = onFlask && pushing ? 1 : 0;
    if (pos !== undefined) m.pos = pos;
    if (port !== undefined) m.port = port;
    // Jobs run on the pump; one is over when the pump is idle again with no error (an error is the Pump
    // error rule's to report, and its stop switches the job off).
    const on = JOBS.find((j) => s.switches[j]);
    if (on && m.job !== on) {
      m.job = on;
      if (on === 'dose') m.doseStart = s.values.dispensed;
      if (on === 'purge') m.purgeStart = s.values.toWaste;
      m.seenBusy = false;
      m.jobPolls = 0;
    }
    if (m.job) {
      m.jobPolls++;
      if (s.values.busy === 1) m.seenBusy = true;
      if (!s.switches[m.job]) m.job = undefined;
      else if (s.values.paused !== 1 && s.values.busy === 0 && !s.values.error && (m.seenBusy || m.jobPolls >= 3)) {
        s.switches[m.job] = false;
        m.job = undefined;
      }
    }
    // A pause ends with its job (switched off, Stop all, a safety stop).
    if (!JOBS.some((j) => s.switches[j])) s.values.paused = 0;
    // Dose progress: since the last Dose was switched on (stays shown after it ends). Zero counters can
    // take Added to flask below where the dose started: the dose then counts from there.
    if (m.doseStart !== undefined && s.values.dispensed < m.doseStart) m.doseStart = s.values.dispensed;
    s.values.doseDone = m.doseStart === undefined ? 0 : Math.max(0, s.values.dispensed - m.doseStart);
    const target = s.setpoints.dose;
    s.values.doseLeft = target === undefined ? undefined : Math.max(0, target - s.values.doseDone);
    // Purge progress, the same way: since the last Purge was switched on.
    s.values.purged = m.purgeStart === undefined ? 0 : Math.max(0, s.values.toWaste - m.purgeStart);
    const purgeTarget = s.setpoints.purgeMl;
    s.values.purgeLeft = purgeTarget === undefined ? undefined : Math.max(0, purgeTarget - s.values.purged);
    // Error 7 while idle on two polls = the pump is no longer initialized (power cycle): the drive is off.
    // (Our pump showed no error 7 before its first initialization; bench check.)
    m.lostInit = s.values.error === 7 && s.values.busy === 0 ? m.lostInit + 1 : 0;
    if (m.lostInit >= 2) s.switches.drive = false;
  },
  safety: sp30Safety,
  simulate: () => new Sp30Sim().transport,
  status: (s) => (jobRunning(s) || s.values.busy === 1 ? 'Pumping' : s.values.paused === 1 ? 'Paused' : 'Idle'),
};

/** A dose or purge is on and not paused. */
function jobRunning(s: DeviceSnapshot): boolean {
  return !!(s.switches.dose || s.switches.purge) && s.values.paused !== 1;
}

/**
 * Initialize: Z<force>,<input port>,<output port> (p. 18, p. 23): input left at port 1, output = the waste port,
 * where the syringe is emptied. THEN N0 (3000 increments per stroke, p. 22): the SP30 refuses N before Z.
 * Force by syringe size (p. 23): full for ≥ 1 mL, half for 250–500 µL, a third below.
 */
function initCommand(set: Record<string, number>): string {
  const ml = syringe(set);
  const force = ml >= 1 ? 0 : ml >= 0.25 ? 1 : 2;
  return `Z${force},0,${set.wastePort ?? DEFAULTS.wastePort}N0R`;
}

/**
 * The rest of a paused job, from the pump's state now: push what is in the syringe out of the job's port (only
 * as much as is left), then fresh strokes for the remainder. Left errs low (Added to flask errs high), so a
 * resumed dose never adds more than was asked.
 */
export function resumeCommand(job: 'dose' | 'purge', { set, intended, snapshot }: SetpointContext): string {
  const ml = syringe(set);
  const v = snapshot.values;
  if (!snapshot.switches.drive) throw new Error('Switch Drive on first: the pump must be initialized to resume.');
  if (v.busy === 1) throw new Error('The pump is still moving; wait for it to stop.');
  if (v.error) throw new Error(`The pump reports error ${v.error}: fix it (Start over initializes the pump) before resuming.`);
  const left = (job === 'dose' ? v.doseLeft : v.purgeLeft) ?? 0;
  const pos = v.pos ?? 0;
  const to = job === 'dose' ? (set.flaskPort ?? DEFAULTS.flaskPort) : (set.wastePort ?? DEFAULTS.wastePort);
  const fill = job === 'dose' ? (intended.fillRate ?? intended.doseRate) : intended.fillRate;
  const push = job === 'dose' ? intended.doseRate : intended.fillRate;
  if (fill === undefined || push === undefined) throw new Error('Set the rates first.');
  const leftInc = toInc(left, ml);
  if (leftInc < 1) throw new Error(`Nothing left to ${job}: switch ${job === 'dose' ? 'Dose' : 'Purge'} off.`);
  let cmd = '';
  let rest = left;
  if (pos > 0) {
    const n = Math.min(pos, leftInc);
    cmd += `B${to}V${checkV(push, ml, job === 'dose' ? 'Dose rate' : 'Fill rate')}A${pos - n}M${SETTLE_MS}`;
    rest = Math.max(0, left - toMl(n, ml));
  }
  if (toInc(rest, ml) >= 1 && pos - Math.min(pos, leftInc) === 0) {
    const plan = planTransfer({
      what: job === 'dose' ? 'The rest of the dose' : 'The rest of the purge', volumeMl: rest, syringeMl: ml,
      fillRate: fill, pushRate: push, fromPort: set.reagentPort ?? DEFAULTS.reagentPort, toPort: to,
    });
    return cmd + plan.cmd;
  }
  return cmd + 'R';
}

/** The syringe size from the settings; refuses (throws) while it is not set. */
function syringe(set: Record<string, number>): number {
  const ml = set.syringeMl ?? DEFAULTS.syringeMl;
  if (!(ml > 0)) throw new Error('Set the syringe size first (Safety → Ports and syringe), as printed on the barrel. The pump cannot tell which syringe is fitted.');
  return ml;
}

function checkV(rateMlMin: number, ml: number, what = 'Rate'): number {
  const v = rateToV(rateMlMin, ml);
  if (v < V_MIN || v > V_MAX) {
    throw new Error(`${what}: a ${ml} mL syringe runs at ${tidy(vToRate(V_MIN, ml))}–${tidy(vToRate(V_MAX, ml))} mL/min (the pump's 5–6000 pulses/s, p. 26)`);
  }
  return v;
}

const tidy = (v: number) => String(Number(v.toPrecision(3)));
