import { MODBUS } from '../../core/protocol';
import type { DeviceDriver } from '../../core/types';
import {
  doseEnded, doseNow, doseNowStarted, dosePaused, doseResumed, doseStarted, intoFlask, MAX_RPM, MIN_RPM, nextDoseStep, pollDose, PAUSED, PUMPING, rateOf, resumeDose, startDose, WAITING,
} from './dosing';
import { pumpVolume } from '../shared/innofluid/pumpSafety';
import { handyPumpSafety } from './safety';
import { HandyPumpSim } from './sim';
import { mlPerRevFor, TUBING } from './tubing';

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Innofluid ST-HandyPump with a HandyPump01 head — single-channel peristaltic pump, speed in rpm.
// The module to read for: Modbus RTU on RS-485 (core/modbus.ts), several pumps on ONE cable (each card
// owns an address), a flow the app computes from rpm and the tubing fitted, and a job the APP times because the
// pump cannot (Dose: dosing.ts, DeviceDriver.nextStep).
// Sources (docs/manuals/innofluid-st-handypump/notes.md): Innofluid "Standard MODBUS Communication
// Protocol" (registers 1000–1002, p. 3–4; confirmed as this pump's map when the maker sent it with the user
// manual), the ST-HandyPump user manual (RS-485 on pins 5 A+ / 4 B−, address 1–32 on the knob, p. 3–8) and
// the datasheet (Drifton, 2023).
// Our units: 2 × ST-HandyPump with HandyPump01 heads (Elexan quote 2611051v1, 2026-11-05). Not on the bench yet.
//
// How the app drives it:
// - The pump's own register map is three registers: start/stop (1000), direction (1001), speed (1002,
//   float rpm). It knows nothing about tubing, so the app turns rpm into mL/min with "mL per turn", filled in
//   from the Tubing inner diameter (maker's flow table, tubing.ts) and open to calibration.
// - PUMP runs at the set Speed until switched off. DOSE gives a volume at a rate, once or several times at an
//   interval; the app works out the speed and times start and stop (dosing.ts).
// - "Speed" and "Flow" are the set speed while the pump reports running, else 0. There is no tachometer.
// - DIRECTION can be reversed from the picture of the pump head, only while the pump stands still. The user says
//   which tube end goes to the flask; a dose refuses to start (and pauses) while the pump would pull out of it.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export { MAX_RPM };

/**
 * mL per turn while no tubing is set: the largest tubing (25#, 1.22 mL per turn). Any smaller tubing moves
 * less, so Dispensed reads HIGH and the volume limit stops early, never late.
 */
export const DEFAULT_ML_PER_REV = 1.22;

export const REG = { run: 1000, direction: 1001, speed: 1002 } as const;

export const handyPump: DeviceDriver = {
  model: 'innofluidHandyPump',
  displayName: 'Innofluid ST-HandyPump',
  source: 'innofluid-st-handypump',
  kind: 'Peristaltic pump',
  protocol: MODBUS,
  serial: { baudRate: 9600, dataBits: 8, parity: 'even', stopBits: 1, flowControl: 'none' },
  // Modbus units have no name; any number back from R1001 means a pump answers at this address.
  identify: (reply) => /^\d+(\.\d+)?$/.test(reply.trim()),
  provides: ['pump', 'dosing'],
  groups: [
    { key: 'dose', label: 'Dose', partOf: 'ch1' },
    // Programs: one role for the whole pump. Dose ends by itself; `also` keeps a program's dose a single one.
    { key: 'ch1', label: 'Pump', channel: true, kind: 'pump-channel', dose: { volume: 'dose', rate: 'doseRate', switch: 'dose', also: { doses: 1 } } },
    { key: 'tubing', label: 'Tubing', partOf: 'ch1' },
  ],
  views: [{ kind: 'peristalticHead', group: 'dose' }],
  readings: [
    { key: 'doseDone', label: 'Dosed', unit: 'mL', chart: true, primary: true, decimals: 2, group: 'dose' },
    { key: 'doseLeft', label: 'Left', unit: 'mL', decimals: 2, group: 'dose' },
    // 0 no dose, 1 pumping, 2 waiting for the next one, 3 paused. The safety rules read it.
    { key: 'doseState', label: 'Dose state', unit: 'code', hidden: true, group: 'dose' },
    { key: 'doseNo', label: 'Dose number', unit: '', hidden: true, group: 'dose' },
    { key: 'doseOf', label: 'Doses planned', unit: '', hidden: true, group: 'dose' },
    { key: 'thisDose', label: 'In this dose', unit: 'mL', hidden: true, group: 'dose' },
    { key: 'nextIn', label: 'Next dose in', unit: 's', hidden: true, group: 'dose' },
    { key: 'paused', label: 'Paused', unit: '0/1', hidden: true, group: 'dose' },
    { key: 'pauseWhy', label: 'Pause reason', unit: 'code', hidden: true, group: 'dose' },
    { key: 'flow', label: 'Flow', unit: 'mL/min', chart: true, primary: true, decimals: 3, group: 'ch1' },
    { key: 'speed', label: 'Speed', unit: 'rpm', decimals: 1, group: 'ch1' },
    { key: 'dispensed', label: 'Dispensed', unit: 'mL', decimals: 2, group: 'ch1' },
    { key: 'pulledBack', label: 'Pulled back out', unit: 'mL', decimals: 2, hidden: true, group: 'ch1' },
    // 1 = running, 0 = stopped (p. 3). Read back every poll so a start or stop on the pump is seen.
    { key: 'running', label: 'Pump running', unit: '0/1', cmd: `R${REG.run}`, hidden: true, group: 'ch1' },
    // 1 = clockwise, 0 = counter-clockwise (p. 3), from the Direction setpoint's read-back.
    { key: 'dir', label: 'Direction', unit: '1=CW/0=CCW', hidden: true, group: 'ch1' },
    { key: 'rateMax', label: 'Fastest rate', unit: 'mL/min', hidden: true, group: 'dose' },
  ],
  setpoints: [
    { key: 'dose', label: 'Dose', unit: 'mL', cmd: 'dose', local: true, min: 0.01, max: 5000, step: 0.01, decimals: 2, tolerance: 0, group: 'dose' },
    { key: 'doseRate', label: 'Rate', unit: 'mL/min', cmd: 'doseRate', local: true, min: 0.001, max: 1500, step: 0.001, decimals: 3, tolerance: 0, maxKey: 'rateMax', group: 'dose' },
    { key: 'doses', label: 'How many', unit: 'doses', cmd: 'doses', local: true, initial: 1, min: 1, max: 999, step: 1, decimals: 0, tolerance: 0, group: 'dose' },
    { key: 'interval', label: 'One every', unit: 'min', cmd: 'interval', local: true, min: 0.1, max: 1440, step: 0.1, decimals: 1, tolerance: 0, hint: 'Start to start. Only used for more than one dose.', group: 'dose' },
    {
      key: 'speed', label: 'Speed', unit: 'rpm', cmd: `WF${REG.speed}`, readCmd: `RF${REG.speed}`,
      min: MIN_RPM, max: MAX_RPM, step: 0.1, decimals: 1,
      tolerance: 0.05, toleranceRel: 0.0005, // a float keeps ~7 figures
      actualKey: 'speed', switchKey: 'run', group: 'ch1',
    },
    {
      key: 'tubing', label: 'Inner diameter', unit: 'mm', cmd: 'tubing', local: true, persist: true,
      min: 0.5, max: 4.8, step: 0.01, decimals: 2, tolerance: 0, group: 'tubing',
      choices: TUBING.map((t) => ({ value: t.mm, label: `${t.name} tubing` })),
      hint: '1.6 mm wall: 0.8, 1.6, 2.4, 3.1 or 4.8 mm',
    },
    {
      key: 'mlPerRev', label: 'mL per turn', unit: 'mL', cmd: 'mlPerRev', local: true, persist: true,
      min: 0.001, max: 5, step: 0.0001, decimals: 4, tolerance: 0, group: 'tubing',
      hint: 'Filled in from the diameter. To calibrate: dose 10 mL, weigh it, and enter this value × measured mL ÷ 10.',
    },
    // Set from the picture: which end of the tube goes to the flask (1 = right, 0 = left), and the direction.
    { key: 'flaskSide', label: 'Flask side', unit: '', cmd: 'flaskSide', local: true, persist: true, hidden: true, min: 0, max: 1, step: 1, decimals: 0, tolerance: 0, group: 'dose' },
    { key: 'dir', label: 'Direction', unit: '', cmd: `W${REG.direction}`, readCmd: `R${REG.direction}`, hidden: true, min: 0, max: 1, step: 1, decimals: 0, tolerance: 0, group: 'dose' },
  ],
  switches: [
    {
      key: 'dose', label: 'Dose', on: `W${REG.run}=1`, off: `W${REG.run}=0`, group: 'dose', doneText: 'Dose finished',
      confirmOn: 'Start dosing into the flask? This page times the dose (the pump cannot count volume), so keep it open until the dose is in. If the page or the cable fails, stop the pump on its own key.',
    },
    { key: 'run', label: 'Pump', on: `W${REG.run}=1`, off: `W${REG.run}=0`, group: 'ch1' },
  ],
  actions: [
    {
      // One click, one dose. Not shown while a dose is going in, so a second click cannot stack another one.
      key: 'doseNow', label: 'Dose now', group: 'dose', primary: 'go', logText: 'Dose now: one dose started', lockedOutWith: 'dose',
      shownWhen: (s) => !s.switches.dose || s.values.doseState === WAITING,
      command: doseNow,
      apply: (_, ctx) => doseNowStarted(ctx, Date.now()),
    },
    {
      key: 'pause', label: 'Pause', group: 'dose', primary: 'warn', pauses: 'dose', logText: 'Dose paused',
      shownWhen: (s) => s.switches.dose && s.values.doseState !== PAUSED,
      command: () => `W${REG.run}=0`,
      apply: (s) => dosePaused(s, Date.now()),
    },
    {
      key: 'resume', label: 'Resume', group: 'dose', primary: 'go', resumes: 'dose', logText: 'Dose resumed', lockedOutWith: 'dose',
      shownWhen: (s) => s.switches.dose && s.values.doseState === PAUSED,
      command: resumeDose,
      apply: (_, ctx) => doseResumed(ctx, Date.now()),
    },
  ],
  localSet: (key, v): Record<string, number> => (key === 'tubing' ? { mlPerRev: mlPerRevFor(v) } : {}),
  formatSetpoint: (sp, v, { snapshot: s }) => {
    if (s.values.doseState === PUMPING || s.values.doseState === WAITING) throw new Error(`A dose is running: ${sp.key === 'speed' ? 'change its Rate, or ' : ''}Pause it first.`);
    if (sp.key === 'dir' && (s.switches.run || s.values.running === 1)) throw new Error('Stop the pump before changing its direction.');
    return `${sp.cmd}=${v}`;
  },
  switchCommand: (sw, on, ctx) => {
    if (!on) return sw.off;
    if (sw.key === 'dose') return startDose(ctx);
    if (ctx.snapshot.switches.dose) throw new Error('A dose is going on: switch Dose off first.');
    return sw.on;
  },
  switched: (sw, on, ctx, now) => {
    if (sw.key !== 'dose') return;
    if (on) return doseStarted(ctx, now);
    doseEnded(ctx.snapshot, now);
  },
  nextStep: nextDoseStep,
  stopCommands: [`W${REG.run}=0`],
  // No keypad lock to release: the pump's keys stay live while it is under Modbus control.
  derive: (s, dt) => {
    const mlPerRev = s.setpoints.mlPerRev ?? DEFAULT_ML_PER_REV;
    const sp = s.setpoints.speed;
    s.values.dir = s.setpoints.dir;
    s.values.rateMax = s.setpoints.mlPerRev === undefined ? undefined : rateOf(MAX_RPM, mlPerRev);
    s.values.dispensed ??= 0;
    s.values.pulledBack ??= 0;
    const into = intoFlask(s.setpoints) !== false; // not known counts as into the flask (errs high)
    let rate: number;
    if (pollDose(s, Date.now())) {
      rate = sp === undefined ? s.values.flow ?? 0 : sp * mlPerRev; // metered by the dose itself
    } else {
      const run = pumpVolume(s, sp === undefined ? undefined : sp * mlPerRev, dt);
      rate = run.rate;
      // Reversed since the last poll: still counted as in (errs high).
      s.values[into || (s.values.flow ?? 0) > 0 ? 'dispensed' : 'pulledBack']! += run.added;
    }
    // Positive = into the flask, negative = out of it.
    s.values.flow = into || rate === 0 ? rate : -rate;
    s.values.speed = rate === 0 ? 0 : sp ?? Math.abs(rate) / mlPerRev;
  },
  safety: handyPumpSafety,
  simulate: () => new HandyPumpSim().transport,
  status: (s) =>
    s.switches.run || s.values.running === 1 ? 'Pumping' : s.values.doseState === PAUSED ? 'Paused' : s.values.doseState === WAITING ? 'Waiting' : 'Idle',
};
