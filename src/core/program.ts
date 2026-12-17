// Programs ("methods", DESIGN §6, D74): a list of steps. In each step every role (heater, stirrer, reagentA…)
// keeps, sets, ramps, switches, presses a card button or doses, and the step goes on after a time, at a reading,
// when a person confirms, or when the step's jobs are done. A role is filled by one function of a unit on the
// page (Hotplate › Heating), matched by the function's `kind`. File: `.reactor.json`, format reactor-method/0.2
// (docs/method-format.md), with the additions in D74 (switch, off and button fields; "done").

import type { DeviceDriver, FunctionGroup } from './types';

export const FORMAT = 'reactor-method/0.2';

export interface RoleSpec {
  /** Function kind that can fill the role (FunctionGroup.kind): hotplate, overhead-stirrer, syringe-pump… */
  kind: string;
  label?: string;
  /** Models preferred when several units qualify (a hint). */
  prefer?: string[];
}

/**
 * What a role does in a step. Shorthands: "keep" (or nothing), "off" (main switch off), "on" (main switch on),
 * { "set": 60 } (main setpoint, then main switch on). Long form:
 *   set   { setpointKey: value } — set these setpoints (any of the unit's)
 *   ramp  { setpointKey: end }   — ramp from the value now (or `from`) to `end` over the step's time
 *   on    true | switchKey       — switch on (the main switch, or this one) if it is off
 *   off   true | switchKey       — switch off
 *   press buttonKey              — press a card button (Empty to waste, Start over)
 *   dose  "10 mL", rate "0.5 mL/min" — dose a volume (the function's `dose`), the step's jobs end when it is in
 */
export type RoleDo =
  | 'keep'
  | 'off'
  | 'on'
  | {
      set?: number | Record<string, number>;
      ramp?: number | Record<string, number>;
      from?: number;
      on?: boolean | string;
      off?: boolean | string;
      press?: string;
      dose?: string | number;
      rate?: string | number;
    };

export type GoOn =
  | { time: string | number }
  | { reading: string; atLeast?: number; atMost?: number }
  | { person: string; record?: string[] }
  | 'done'
  | 'dose';

export interface Step {
  name?: string;
  do?: Record<string, RoleDo>;
  goOnWhen?: GoOn;
  /** For planning a step that waits (reading, person). */
  estimate?: string;
}

export interface Program {
  format: string;
  name: string;
  description?: string;
  author?: string;
  created?: string;
  equipment: Record<string, RoleSpec>;
  limits?: Record<string, { min?: number; max?: number }>;
  steps: Step[];
  /** What Stop does per role: "off" or "keep" (default: pumps off, everything else keeps). */
  onAbort?: Record<string, 'off' | 'keep'>;
  derivedFrom?: { recording?: string; program?: string };
}

// ---------- units ----------

/** "90 s", "5 min", "1.5 h", or a number of seconds. */
export function parseDuration(v: string | number): number {
  if (typeof v === 'number') return v;
  const m = /^\s*([\d.]+)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)?\s*$/i.exec(v);
  if (!m) throw new Error(`"${v}" is not a duration (e.g. "90 s", "5 min", "1.5 h")`);
  const n = Number(m[1]);
  const u = (m[2] ?? 's').toLowerCase();
  return u.startsWith('h') ? n * 3600 : u.startsWith('m') ? n * 60 : n;
}

/** "10 mL", "250 µL", "0.01 L", or a number of mL. */
export function parseVolume(v: string | number): number {
  if (typeof v === 'number') return v;
  const m = /^\s*([\d.]+)\s*(ml|µl|ul|l)?\s*$/i.exec(v);
  if (!m) throw new Error(`"${v}" is not a volume (e.g. "10 mL", "250 µL")`);
  const n = Number(m[1]);
  const u = (m[2] ?? 'ml').toLowerCase();
  return u === 'l' ? n * 1000 : u === 'µl' || u === 'ul' ? n / 1000 : n;
}

/** "0.5 mL/min", "30 mL/h", "100 µL/min", or a number of mL/min. */
export function parseRate(v: string | number): number {
  if (typeof v === 'number') return v;
  const m = /^\s*([\d.]+)\s*(ml|µl|ul)?\s*\/\s*(min|h|s)\s*$/i.exec(v) ?? /^\s*([\d.]+)\s*$/.exec(v);
  if (!m) throw new Error(`"${v}" is not a rate (e.g. "0.5 mL/min")`);
  const n = Number(m[1]);
  const vol = (m[2] ?? 'ml').toLowerCase() === 'ml' ? 1 : 1 / 1000;
  const per = (m[3] ?? 'min').toLowerCase();
  return n * vol * (per === 'h' ? 1 / 60 : per === 's' ? 60 : 1);
}

export const fmtDuration = (s: number): string =>
  s >= 3600 && s % 360 === 0 ? `${s / 3600} h` : s >= 60 && s % 6 === 0 ? `${+(s / 60).toFixed(1)} min` : `${Math.round(s)} s`;

// ---------- functions of a unit ----------

/** The function a key belongs to for programs: a `partOf` function counts as its main function. */
export function roleFunction(driver: DeviceDriver, fn: string | undefined): string | undefined {
  const g = driver.groups?.find((x) => x.key === fn);
  return g?.partOf ?? fn;
}

/** The functions on a unit that can fill a role (have a `kind`). */
export function roleFunctions(driver: DeviceDriver): FunctionGroup[] {
  return (driver.groups ?? []).filter((g) => g.kind);
}

/** Setpoints, switches and buttons a role filled by this function can use (its own and those `partOf` it). */
export function roleSpecs(driver: DeviceDriver, fn: string) {
  const inRole = (g?: string) => roleFunction(driver, g) === fn;
  return {
    setpoints: driver.setpoints.filter((s) => inRole(s.group)),
    switches: driver.switches.filter((s) => inRole(s.group)),
    actions: (driver.actions ?? []).filter((a) => inRole(a.group)),
    readings: driver.readings.filter((r) => inRole(r.group)),
  };
}

/** The setpoint `{ "set": 60 }` means, and the switch "on"/"off" mean. */
export function mainSpecs(driver: DeviceDriver, fn: string) {
  const g = driver.groups?.find((x) => x.key === fn);
  const own = driver.setpoints.filter((s) => s.group === fn);
  const setpoint = own.find((s) => s.switchKey) ?? own[0];
  const switchKey = setpoint?.switchKey ?? driver.switches.find((s) => s.group === fn)?.key ?? g?.dose?.switch;
  return { setpoint: setpoint?.key, switch: switchKey, group: g };
}

/** A role's step entry in long form. */
export interface RoleAct {
  set: Record<string, number>;
  ramp: Record<string, number>;
  from?: number;
  on?: string;
  off?: string;
  press?: string;
  dose?: { ml: number; rate: number };
}

export function normalizeDo(d: RoleDo | undefined, driver: DeviceDriver, fn: string): RoleAct | undefined {
  if (d === undefined || d === 'keep') return undefined;
  const main = mainSpecs(driver, fn);
  const need = (k: string | undefined, what: string) => {
    if (!k) throw new Error(`${main.group?.label ?? fn} has no ${what}`);
    return k;
  };
  if (d === 'off') return { set: {}, ramp: {}, off: need(main.switch, 'switch') };
  if (d === 'on') return { set: {}, ramp: {}, on: need(main.switch, 'switch') };
  const act: RoleAct = { set: {}, ramp: {}, from: d.from };
  if (typeof d.set === 'number') {
    act.set[need(main.setpoint, 'setpoint')] = d.set;
    act.on = main.switch;
  } else if (d.set) Object.assign(act.set, d.set);
  if (typeof d.ramp === 'number') {
    act.ramp[need(main.setpoint, 'setpoint')] = d.ramp;
    act.on ??= main.switch;
  } else if (d.ramp) Object.assign(act.ramp, d.ramp);
  if (d.on !== undefined && d.on !== false) act.on = d.on === true ? need(main.switch, 'switch') : d.on;
  if (d.off !== undefined && d.off !== false) act.off = d.off === true ? need(main.switch, 'switch') : d.off;
  if (d.press) act.press = d.press;
  if (d.dose !== undefined) {
    if (!main.group?.dose) throw new Error(`${main.group?.label ?? fn} cannot dose a volume`);
    act.dose = { ml: parseVolume(d.dose), rate: parseRate(d.rate ?? NaN) };
    if (!(act.dose.rate > 0)) throw new Error('A dose needs a rate, e.g. "0.5 mL/min"');
  }
  return act;
}

/** Back to the file form, shortest first. */
export function denormalize(a: RoleAct, driver: DeviceDriver, fn: string): RoleDo {
  const main = mainSpecs(driver, fn);
  const setKeys = Object.keys(a.set);
  const nothingElse = !Object.keys(a.ramp).length && !a.press && !a.dose && a.from === undefined;
  if (!setKeys.length && nothingElse && !a.on && a.off === main.switch) return 'off';
  if (!setKeys.length && nothingElse && !a.off && a.on === main.switch) return 'on';
  if (setKeys.length === 1 && setKeys[0] === main.setpoint && nothingElse && !a.off && a.on === main.switch) return { set: a.set[setKeys[0]] };
  const out: Exclude<RoleDo, string> = {};
  if (setKeys.length) out.set = { ...a.set };
  if (Object.keys(a.ramp).length) out.ramp = { ...a.ramp };
  if (a.from !== undefined) out.from = a.from;
  if (a.on) out.on = a.on === main.switch ? true : a.on;
  if (a.off) out.off = a.off === main.switch ? true : a.off;
  if (a.press) out.press = a.press;
  if (a.dose) {
    out.dose = `${+a.dose.ml.toFixed(4)} mL`;
    out.rate = `${+a.dose.rate.toFixed(4)} mL/min`;
  }
  return out;
}

// ---------- reading and checking a file ----------

/** Parse a `.reactor.json`. Throws with every problem found. */
export function parseProgram(text: string): Program {
  let p: Program;
  try {
    p = JSON.parse(text) as Program;
  } catch (e) {
    throw new Error(`Not a program file (JSON): ${(e as Error).message}`);
  }
  const errs: string[] = [];
  if (typeof p !== 'object' || !p) throw new Error('Not a program file');
  if (p.format && !/^reactor-method\/0\.2/.test(p.format)) errs.push(`Format ${p.format} is not supported (this app reads ${FORMAT})`);
  if (!p.name) errs.push('No name');
  if (!p.equipment || typeof p.equipment !== 'object') errs.push('No equipment (roles)');
  if (!Array.isArray(p.steps) || !p.steps.length) errs.push('No steps');
  for (const [i, s] of (p.steps ?? []).entries()) {
    for (const role of Object.keys(s.do ?? {})) if (!p.equipment?.[role]) errs.push(`Step ${i + 1}: role "${role}" is not in the equipment`);
    const g = s.goOnWhen;
    try {
      if (g && typeof g === 'object' && 'time' in g) parseDuration(g.time);
      if (g && typeof g === 'object' && 'reading' in g && !p.equipment?.[g.reading.split('.')[0]]) errs.push(`Step ${i + 1}: reading "${g.reading}" names no role`);
    } catch (e) {
      errs.push(`Step ${i + 1}: ${(e as Error).message}`);
    }
  }
  if (errs.length) throw new Error(errs.join('; '));
  p.format ??= FORMAT;
  return p;
}

/** The program with its preferred models under today's names (`current`: see currentModel in src/modules). */
export function renameModels(p: Program, current: (model: string) => string): Program {
  for (const r of Object.values(p.equipment)) if (r.prefer) r.prefer = r.prefer.map(current);
  return p;
}

export function newProgram(name = 'New program'): Program {
  return { format: FORMAT, name, created: new Date().toISOString().slice(0, 10), equipment: {}, steps: [{ name: 'Step 1', goOnWhen: { time: '1 min' } }] };
}

/** Planned length of a step in seconds (time, estimate, or dose volume ÷ rate), for the table. */
export function plannedSeconds(step: Step, acts: (RoleAct | undefined)[]): number | undefined {
  const g = step.goOnWhen;
  if (g && typeof g === 'object' && 'time' in g) return parseDuration(g.time);
  if (g === 'done' || g === 'dose') {
    const t = acts.map((a) => (a?.dose ? (a.dose.ml / a.dose.rate) * 60 : 0));
    const max = Math.max(0, ...t);
    if (max > 0) return max;
  }
  return step.estimate ? parseDuration(step.estimate) : undefined;
}

export function describeGoOn(g: GoOn | undefined): string {
  if (!g) return 'go on at once';
  if (g === 'done' || g === 'dose') return 'when its jobs are done';
  if ('time' in g) return `after ${typeof g.time === 'number' ? fmtDuration(g.time) : g.time}`;
  if ('reading' in g) return `when ${g.reading} ${g.atLeast !== undefined ? `≥ ${g.atLeast}` : `≤ ${g.atMost}`}`;
  return `when a person confirms: "${g.person}"`;
}
