import type { ModuleSafety, SafetyRule } from '../../core/types';
import { ERRORS } from '../../core/keyto';
import { noStirring } from '../shared/innofluid/pumpSafety';

// Safety rules owned by the syringe pump module. They stop the pump's Drive (T, terminate, p. 31).
// A syringe pump cannot run away like a peristaltic pump left on: every move ends by itself. What can go
// wrong is a move into a blocked line (pressure), the syringe's contents pushed into the flask by an
// initialization, dosing faster or more than meant, and dosing into an unstirred flask.

/** Defaults of the settings the module itself uses (on the Ports and syringe rule). */
export const DEFAULTS = { syringeMl: 5, ports: 6, flaskPort: 1, wastePort: 6 } as const;

/**
 * Holds the plumbing every other part of the module relies on, and refuses a plumbing that would let an
 * initialization (which empties the syringe through the waste port) push the syringe into the flask.
 */
export const setup: SafetyRule = {
  key: 'setup',
  label: 'Ports and syringe',
  why: 'Initializing (switching Drive on) pushes the plunger to the top and empties the syringe through the waste port. If the waste port were the flask port, everything in the syringe would go into the reaction. Volumes and rates on the card are also worked out from the syringe size set here, so it must match the syringe fitted.',
  switches: ['drive'],
  required: true,
  settings: [
    { key: 'syringeMl', label: 'Syringe size', unit: 'mL', default: DEFAULTS.syringeMl, min: 0.05, max: 12.5, step: 0.05, hint: 'The glass syringe fitted (50 µL–5 mL; 12.5 mL on some models). Sets every volume and rate on the card.' },
    { key: 'ports', label: 'Valve ports', unit: '', default: DEFAULTS.ports, min: 2, max: 12, step: 1, hint: 'SP30-S6: 6.' },
    { key: 'flaskPort', label: 'Port to the flask', unit: '', default: DEFAULTS.flaskPort, min: 1, max: 12, step: 1, hint: 'Volume pushed out while the valve is on this port counts as Added to flask.' },
    { key: 'wastePort', label: 'Waste port', unit: '', default: DEFAULTS.wastePort, min: 1, max: 12, step: 1, hint: 'Initializing empties the syringe through this port. Plumb it to a waste bottle.' },
  ],
  evaluate({ set }) {
    const { syringeMl, ports, flaskPort, wastePort } = set;
    if (flaskPort === wastePort) return { state: 'trip', text: `Waste port and flask port are both ${flaskPort}: initializing would empty the syringe into the flask` };
    for (const [name, p] of [['Flask', flaskPort], ['Waste', wastePort]] as const) {
      if (p > ports) return { state: 'trip', text: `${name} port ${p} does not exist on a ${ports}-port valve` };
    }
    return { state: 'ok', text: `${syringeMl} mL syringe · flask port ${flaskPort} · waste port ${wastePort} · ${ports} ports` };
  },
};

/**
 * Overloads stop the pump by themselves (p. 44); this rule makes them a safety stop on the card, so the
 * cause is logged with a camera clip and nobody carries on before looking at the line.
 */
const SERIOUS = [1, 9, 10, 12];
export const pumpError: SafetyRule = {
  key: 'pumpError',
  label: 'Pump error',
  why: 'A plunger overload means the line is blocked or the back pressure is too high (p. 28: narrow or long tubing at a high rate); pushing on could burst a fitting and spray reagent. A valve overload means the valve is jammed. The pump stops by itself; this rule also stops the drive, logs it and asks you to check the line before you initialize again.',
  switches: ['drive'],
  required: true,
  evaluate({ s, mem }) {
    const e = s.values.error;
    if (e === undefined) return { state: 'idle', text: 'No status read yet' };
    const was = mem.last as number | undefined;
    mem.last = e;
    if (SERIOUS.includes(e)) {
      // Trip once when it appears; after Reset the error stays until the pump is initialized again.
      if (was !== e) return { state: 'trip', text: `Pump reports ${ERRORS[e]}` };
      return { state: 'near', text: `${ERRORS[e]} · check the line, then switch Drive on to initialize` };
    }
    if (e === 7) return { state: 'near', text: 'Not initialized · switch Drive on (empties the syringe to waste)' };
    if (e) return { state: 'near', text: `Pump reports ${ERRORS[e] ?? `error ${e}`}` };
    return { state: s.values.busy === 1 ? 'ok' : 'idle', text: s.values.busy === 1 ? 'Moving, no error' : 'Idle, no error' };
  },
};

/** The status byte is what says the pump is moving and whether it failed; without it the app is blind. */
export const statusReading: SafetyRule = {
  key: 'statusReading',
  label: 'Status reading',
  why: 'The other rules and Added to flask rely on the pump\'s status (moving, error) and plunger position. If the status stays missing while the drive is on, a move or an overload would go unseen, so the pump is told to stop. If it is not answering at all, the stop is repeated every 5 s and goes through as soon as it answers.',
  switches: ['drive'],
  required: true,
  whileSilent: true,
  settings: [{ key: 'statusLostS', label: 'Stop after no status for', unit: 's', default: 5, min: 2, max: 60, step: 1 }],
  evaluate({ s, set, mem, now }) {
    if (s.values.status !== undefined) mem.lastSeen = now;
    const last = (mem.lastSeen as number | undefined) ?? now;
    mem.lastSeen = last;
    if (!s.switches.drive) return { state: 'idle', text: s.values.status === undefined ? 'Drive off · no status yet' : 'Drive off' };
    if (s.values.status !== undefined) return { state: 'ok', text: s.values.busy === 1 ? 'Pump reports moving' : 'Pump reports idle' };
    const gone = Math.round((now - last) / 1000);
    if (now - last >= set.statusLostS * 1000) return { state: 'trip', text: `No status for ${gone} s with the drive on` };
    return { state: 'near', text: `No status for ${gone} s · stops at ${set.statusLostS} s` };
  },
};

/** Dosing rate into the flask: the pump's own speed setting AND the rate measured from the plunger. */
export const rateLimit: SafetyRule = {
  key: 'rate',
  label: 'Max rate into flask',
  why: 'Adding reagent faster than planned can make an exothermic reaction run away, and a fast push through narrow tubing builds pressure (p. 28). This stops the pump while it pushes into the flask faster than the limit, whether the speed came from the card or from the bench terminal.',
  switches: ['drive'],
  defaultOn: true,
  settings: [{ key: 'rateMax', label: 'Max rate into flask', unit: 'mL/min', default: 5, min: 0.01, max: 600, step: 0.01, hint: 'Set per reaction. Moves to and from other ports (reservoir, waste) are not limited.' }],
  evaluate({ s, set }) {
    const max = set.rateMax;
    const setRate = s.setpoints.rate;
    const flow = s.values.flow ?? 0;
    const shown = setRate === undefined ? '?' : setRate.toFixed(3);
    if (s.values.running !== 1) {
      if (setRate !== undefined && setRate > max) return { state: 'near', text: `Pump speed ${shown} mL/min is above ${max} mL/min · a push into the flask would stop` };
      return { state: 'idle', text: `Not dosing into the flask · limit ${max} mL/min` };
    }
    // Measured flow gets 25 % for the position sampled mid-poll; the pump's own speed is exact.
    if ((setRate !== undefined && setRate > max * 1.001) || flow > max * 1.25) {
      return { state: 'trip', text: `Dosing into the flask at ${Math.max(setRate ?? 0, flow).toFixed(3)} mL/min, limit ${max}` };
    }
    return { state: setRate !== undefined && setRate > max * 0.9 ? 'near' : 'ok', text: `Dosing at ${shown} mL/min · limit ${max}` };
  },
};

/** Stop once the flask has had its total. Off by default: the right volume depends on the reaction. */
export const volumeLimit: SafetyRule = {
  key: 'volume',
  label: 'Volume limit',
  why: 'Many refills of the syringe can add more than the reaction or the flask can take. This stops the pump when Added to flask (everything pushed out of the flask port, counted from the plunger position) reaches the limit.',
  switches: ['drive'],
  defaultOn: false,
  settings: [{ key: 'volumeMax', label: 'Max added to flask', unit: 'mL', default: 5, min: 0.01, max: 5000, step: 0.01, hint: 'Pump stops at this total.' }],
  onReset: { note: 'Added to flask set back to 0', apply: (s) => { s.values.dispensed = 0; } },
  evaluate({ s, set }) {
    const v = s.values.dispensed ?? 0;
    const max = set.volumeMax;
    if (v >= max) return { state: 'trip', text: `Added ${v.toFixed(3)} mL to the flask, limit ${max} mL` };
    return { state: v >= max * 0.9 ? 'near' : s.values.running === 1 ? 'ok' : 'idle', text: `${v.toFixed(3)} of ${max} mL` };
  },
};

/** The Innofluid pumps' rule, stopping this pump's drive. It reads `running` (dosing into the flask). */
export const dosingNeedsStirring: SafetyRule = { ...noStirring, switches: ['drive'] };

export const sp30Safety: ModuleSafety = {
  historyS: 0,
  rules: [setup, pumpError, statusReading, rateLimit, volumeLimit, dosingNeedsStirring],
  summary: (s, set) => `${set.syringeMl} mL syringe · flask port ${set.flaskPort} · waste port ${set.wastePort}`,
};
