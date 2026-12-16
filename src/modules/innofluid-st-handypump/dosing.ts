import type { DeviceSnapshot, JobStep, SetpointContext } from '../../core/types';

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Dosing a volume with a pump that only knows start, stop and speed. The APP times it:
//
//   speed = rate ÷ mL per turn          (written once, rounded to the drive's 0.1 rpm)
//   run   = start … until speed × mL per turn × time has reached the dose … stop
//   series: the next dose starts `interval` after the previous one STARTED
//
// The core asks nextStep() what to do next and when (DeviceDriver.nextStep), and carries it out. The volume is
// metered from the time between the pump's answers to start and stop and the speed the pump reports, so a speed
// changed on the pump's knob, a late stop or a gap in the link is counted as it happened, and the rest of the
// dose is adjusted. Dose, rate, number and interval may be changed on the card while it runs.
//
// What this cannot do: if the page, the Pi or the cable dies during a dose, the pump keeps turning.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** HandyPump datasheet: 0.1–300 rpm in 0.1 rpm steps (the generic protocol sheet allows 600; the drive does not). */
export const MIN_RPM = 0.1;
export const MAX_RPM = 300;
/** Start and stop each take up to about 0.1 s to reach the pump: shorter doses would be mostly error. */
export const MIN_DOSE_S = 1;

const RUN = 'W1000=1';
const STOP = 'W1000=0';
const speedCmd = (rpm: number) => `WF1002=${rpm}`;

/** `doseState` reading: what the dose is doing. */
export const IDLE = 0;
export const PUMPING = 1;
export const WAITING = 2;
export const PAUSED = 3;
/** `pauseWhy` reading. */
export const BY_PERSON = 1;
export const STOPPED_ON_PUMP = 2;
export const WRONG_WAY = 3;

interface Dose {
  state: typeof PUMPING | typeof WAITING | typeof PAUSED;
  /** What a paused dose goes back to. */
  was: typeof PUMPING | typeof WAITING;
  /** Doses finished, and mL of the one going on. */
  done: number;
  ml: number;
  /** mL of the whole series. */
  total: number;
  /** Metered up to this time (epoch ms). */
  t: number;
  rpm: number;
  startedAt: number;
  pausedAt: number;
  why: number;
  /** Polls in a row that found the pump stopped although it should turn. */
  stoppedSeen: number;
  /** One dose on command (Dose now), whatever "How many" says. */
  single: boolean;
}
const doses = new WeakMap<DeviceSnapshot, Dose>();

type Vals = Record<string, number | undefined>;
export const rateOf = (rpm: number, mlPerRev: number) => rpm * mlPerRev;
export const rpmFor = (rate: number, mlPerRev: number) => Math.round((rate / mlPerRev) * 10) / 10;
const wantedRpm = (v: Vals) => Math.min(MAX_RPM, Math.max(MIN_RPM, rpmFor(v.doseRate!, v.mlPerRev!)));
const count = (v: Vals) => Math.max(1, v.doses ?? 1);
const planned = (d: Dose | undefined, v: Vals) => (d?.single ? 1 : count(v));
const tidy = (n: number) => String(Number(n.toPrecision(3)));

/**
 * Does the pump push towards the flask? The tube runs over the top of the rotor, so clockwise (1) moves liquid from
 * left to right. Undefined while the direction has not been read or the flask's side has not been chosen.
 */
export function intoFlask(setpoints: Vals): boolean | undefined {
  const { dir, flaskSide } = setpoints;
  return dir === undefined || flaskSide === undefined ? undefined : (dir === 1) === (flaskSide === 1);
}

/** Meter the dose going on up to `now`: the dose, the series and Dispensed. */
function meter(s: DeviceSnapshot, d: Dose, now: number): void {
  if (d.state !== PUMPING || d.stoppedSeen) return;
  const rate = rateOf(s.setpoints.speed ?? d.rpm, s.setpoints.mlPerRev!);
  const added = (rate * Math.max(0, now - d.t)) / 60000;
  d.t = now;
  d.ml += added;
  d.total += added;
  s.values.dispensed = (s.values.dispensed ?? 0) + added;
}

function pause(d: Dose, now: number, why: number): void {
  if (d.state === PAUSED) return;
  d.was = d.state;
  d.state = PAUSED;
  d.pausedAt = now;
  d.why = why;
}

/** Everything that must be right before a dose (or the rest of one) may start. */
function checkReady(v: Vals, s: DeviceSnapshot): void {
  if (v.mlPerRev === undefined) throw new Error('Set the tubing Inner diameter first: the app needs it to turn millilitres into turns.');
  if (v.dose === undefined) throw new Error('Set a Dose (mL) first.');
  if (v.doseRate === undefined) throw new Error('Set a Rate (mL/min) first.');
  if (v.flaskSide === undefined) throw new Error('Choose which tube end goes to the flask first (on the picture of the pump head).');
  const into = intoFlask({ dir: s.setpoints.dir, flaskSide: v.flaskSide });
  if (into === undefined) throw new Error('The pump has not reported its direction yet. Try again in a moment.');
  if (!into) throw new Error('The pump is set to pull liquid OUT of the flask. Press "Pump into flask" first.');
  const rpm = rpmFor(v.doseRate, v.mlPerRev);
  if (rpm < MIN_RPM || rpm > MAX_RPM) {
    throw new Error(`${v.doseRate} mL/min needs ${tidy(v.doseRate / v.mlPerRev)} rpm; with this tubing the pump does ${tidy(rateOf(MIN_RPM, v.mlPerRev))}–${tidy(rateOf(MAX_RPM, v.mlPerRev))} mL/min. Use ${rpm > MAX_RPM ? 'wider' : 'narrower'} tubing or another rate.`);
  }
}

export function startDose({ intended: v, snapshot: s }: SetpointContext, single = false): string[] {
  if (s.switches.run || s.values.running === 1) throw new Error('The pump is already running: switch Pump off first.');
  checkReady(v, s);
  const rpm = wantedRpm(v);
  const secs = (v.dose! / rateOf(rpm, v.mlPerRev!)) * 60;
  if (secs < MIN_DOSE_S) throw new Error(`${v.dose} mL at ${v.doseRate} mL/min takes only ${secs.toFixed(1)} s, too short to time well. Lower the rate so that it takes at least ${MIN_DOSE_S} s.`);
  if (!single && count(v) > 1) {
    if (v.interval === undefined) throw new Error('Set "One every" (min) first: the time from the start of one dose to the start of the next.');
    if (v.interval * 60 < secs + 1) throw new Error(`One dose takes ${Math.ceil(secs)} s, longer than the ${v.interval} min between doses. Raise the interval or the rate.`);
  }
  return [speedCmd(rpm), RUN];
}

/** The pump took the start. */
export function doseStarted({ intended: v, snapshot: s }: SetpointContext, now: number, single = false): Record<string, number> {
  const rpm = wantedRpm(v);
  doses.set(s, { state: PUMPING, was: PUMPING, done: 0, ml: 0, total: 0, t: now, rpm, startedAt: now, pausedAt: 0, why: 0, stoppedSeen: 0, single });
  s.values.running = 1;
  show(s, now);
  return { speed: rpm };
}

/** "Dose now": one dose at once. While a series waits, its next dose is brought forward: the total stays as planned. */
export function doseNow(ctx: SetpointContext): string[] {
  const d = doses.get(ctx.snapshot);
  if (d && d.state !== WAITING) throw new Error(d.state === PAUSED ? 'A dose is paused: Resume it, or switch Dose off first.' : 'A dose is already going in.');
  return startDose(ctx, true);
}

export function doseNowStarted(ctx: SetpointContext, now: number): Record<string, number> {
  const { intended: v, snapshot: s } = ctx;
  const d = doses.get(s);
  if (!d) {
    s.switches.dose = true;
    return doseStarted(ctx, now, true);
  }
  const rpm = wantedRpm(v);
  Object.assign(d, { state: PUMPING, ml: 0, t: now, rpm, startedAt: now }); // the interval counts from this dose
  s.values.running = 1;
  show(s, now);
  return { speed: rpm };
}

/** Dose switched off (by a person, a program, a safety stop): keep what went in on the card. */
export function doseEnded(s: DeviceSnapshot, now: number): void {
  const d = doses.get(s);
  if (!d) return;
  meter(s, d, now);
  if (d.state === PUMPING) s.values.running = 0;
  doses.delete(s);
  s.values.doseDone = d.total;
  s.values.doseState = IDLE;
  s.values.paused = 0;
  s.values.nextIn = undefined;
}

export function dosePaused(s: DeviceSnapshot, now: number): void {
  const d = doses.get(s);
  if (!d || d.state === PAUSED) return;
  meter(s, d, now);
  if (d.state === PUMPING) s.values.running = 0;
  pause(d, now, BY_PERSON);
  show(s, now);
}

export function resumeDose({ intended: v, snapshot: s }: SetpointContext): string[] {
  const d = doses.get(s);
  if (!d) throw new Error('There is no dose to resume.');
  if (s.switches.run || s.values.running === 1) throw new Error('The pump is already running: stop it first.');
  checkReady(v, s);
  return d.was === PUMPING ? [speedCmd(wantedRpm(v)), RUN] : [];
}

export function doseResumed({ intended: v, snapshot: s }: SetpointContext, now: number): Record<string, number> | void {
  const d = doses.get(s);
  if (!d || d.state !== PAUSED) return;
  d.startedAt += now - d.pausedAt; // the interval does not run while paused
  d.state = d.was;
  d.why = 0;
  d.stoppedSeen = 0;
  d.t = now;
  if (d.state === PUMPING) {
    d.rpm = wantedRpm(v);
    s.values.running = 1;
  }
  show(s, now);
  return d.state === PUMPING ? { speed: d.rpm } : undefined;
}

/** What the dose needs next, and when. Read afresh each time, so changes on the card count at once. */
export function nextDoseStep({ intended: v, snapshot: s }: SetpointContext, now: number): JobStep | undefined {
  const d = doses.get(s);
  if (!d || !s.switches.dose || d.state === PAUSED) return undefined;
  const n = planned(d, v);
  const name = (k: number) => (n > 1 ? `Dose ${k} of ${n}` : 'Dose');
  const finish = (st: DeviceSnapshot, at: number) => {
    doseEnded(st, at);
    st.values.doseLeft = 0;
    st.switches.dose = false; // logged by the core as "Dose finished"
  };
  if (d.stoppedSeen === 1) return undefined; // look once more before believing it
  if (d.stoppedSeen) {
    return {
      at: now, log: `${name(d.done + 1)} paused: the pump was stopped on its own key`,
      apply: (st, at) => {
        pause(d, at, STOPPED_ON_PUMP);
        show(st, at);
      },
    };
  }
  if (intoFlask(s.setpoints) === false) {
    // Reversed on the pump's own key: stop before anything is drawn out of the flask.
    return {
      at: now, command: d.state === PUMPING ? STOP : undefined, log: `${name(d.done + 1)} paused: the pump was reversed on its own key`,
      apply: (st, at) => {
        meter(st, d, at);
        if (d.state === PUMPING) st.values.running = 0;
        pause(d, at, WRONG_WAY);
        show(st, at);
      },
    };
  }
  const want = wantedRpm(v);
  const setSpeed = (at: number): JobStep => ({
    at, command: speedCmd(want),
    apply: (st, t) => {
      meter(st, d, t);
      d.rpm = want;
      return { speed: want };
    },
  });
  if (d.state === WAITING) {
    if (d.done >= n) return { at: now, apply: finish }; // fewer doses set meanwhile
    const at = d.startedAt + (v.interval ?? 0) * 60000;
    if ((s.setpoints.speed ?? d.rpm) !== want) return setSpeed(at);
    return {
      at, command: RUN, log: `${name(d.done + 1)} started`,
      apply: (st, t) => {
        Object.assign(d, { state: PUMPING, ml: 0, t, rpm: want, startedAt: t });
        st.values.running = 1;
        show(st, t);
      },
    };
  }
  if (want !== d.rpm) return setSpeed(now);
  const left = v.dose! - d.ml;
  return {
    at: d.t + (Math.max(0, left) / rateOf(s.setpoints.speed ?? d.rpm, v.mlPerRev!)) * 60000,
    command: STOP, log: `${name(d.done + 1)} in`,
    apply: (st, t) => {
      meter(st, d, t);
      st.values.running = 0;
      d.done++;
      d.ml = 0;
      d.state = WAITING;
      if (d.done >= n) finish(st, t);
      else show(st, t);
    },
  };
}

/**
 * After every poll. Returns true while the dose meters the pump itself (then derive() must not count the same
 * running time again).
 */
export function pollDose(s: DeviceSnapshot, now: number): boolean {
  const d = doses.get(s);
  if (d && !s.switches.dose) doseEnded(s, now); // ended by a safety stop or Stop all
  else if (d?.state === PUMPING) {
    if (s.values.running === 0) {
      // Stopped on the pump's own key: metered up to the first poll that sees it; seen twice, nextDoseStep pauses.
      meter(s, d, now);
      d.stoppedSeen++;
    } else {
      if (d.stoppedSeen) d.t = now;
      d.stoppedSeen = 0;
      meter(s, d, now);
    }
  }
  show(s, now);
  return doses.get(s)?.state === PUMPING;
}

/** The dose's numbers on the card. */
function show(s: DeviceSnapshot, now: number): void {
  const d = doses.get(s);
  const n = planned(d, s.setpoints);
  s.values.doseState = d?.state ?? IDLE;
  s.values.paused = d?.state === PAUSED ? 1 : 0;
  s.values.pauseWhy = d?.state === PAUSED ? d.why : 0;
  s.values.doseDone = d ? d.total : s.values.doseDone ?? 0;
  if (d) {
    s.values.doseOf = n;
    s.values.doseNo = Math.min(n, d.done + 1);
    s.values.thisDose = d.ml;
    s.values.nextIn = d.state === WAITING ? Math.max(0, (d.startedAt + (s.setpoints.interval ?? 0) * 60000 - now) / 1000) : undefined;
    s.values.doseLeft = s.setpoints.dose === undefined ? undefined : Math.max(0, (n - d.done) * s.setpoints.dose - d.ml);
  } // no dose going on: Dosed and Left keep showing how the last one ended
}
