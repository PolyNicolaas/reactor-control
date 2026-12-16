// Running a program (DESIGN §6, D74). One step at a time: the step's changes are made through the same calls a
// person uses on the cards (so every safety rule applies, and every change is recorded with source "program"),
// then the step waits for its "go on when". Hold freezes the step's clock and pauses dosing; a safety stop or a
// unit dropping off holds the run; a change by hand to a setpoint being ramped ends that ramp. Stop runs the
// program's onAbort (pumps off by default) and ends the run.

import type { DeviceInstance } from './device';
import { Emitter } from './emitter';
import {
  describeGoOn, mainSpecs, normalizeDo, parseDuration, plannedSeconds, roleFunctions, roleSpecs,
  type Program, type RoleAct, type Step,
} from './program';

export interface ProgramHost {
  devices: DeviceInstance[];
  note(text: string): void;
}

/** Which function on the page fills each role. */
export type Binding = Record<string, { deviceId: string; fn: string } | undefined>;

export interface SetupRow {
  role: string;
  kind: string;
  label?: string;
  assigned?: { deviceId: string; fn: string; text: string };
  /** Units on the page that could fill the role. */
  candidates: { deviceId: string; fn: string; text: string }[];
  problems: string[];
  warnings: string[];
}

const fnText = (d: DeviceInstance, fn: string) => `${d.label} › ${d.groupLabel(fn) ?? d.driver.groups?.find((g) => g.key === fn)?.label ?? fn}`;

/** Pick a unit for every role: the one used last time if it still fits, else a preferred model, else the first free. */
export function suggestBinding(host: ProgramHost, program: Program, previous: Binding = {}): Binding {
  const used = new Set<string>();
  const out: Binding = {};
  for (const [role, spec] of Object.entries(program.equipment)) {
    const cands = host.devices.flatMap((d) => roleFunctions(d.driver).filter((g) => g.kind === spec.kind).map((g) => ({ d, fn: g.key })));
    const free = cands.filter((c) => !used.has(`${c.d.id}/${c.fn}`));
    const prev = previous[role];
    const pick =
      free.find((c) => prev && c.d.id === prev.deviceId && c.fn === prev.fn) ??
      (spec.prefer ?? []).map((m) => free.find((c) => c.d.driver.model === m)).find(Boolean) ??
      free[0];
    if (pick) {
      used.add(`${pick.d.id}/${pick.fn}`);
      out[role] = { deviceId: pick.d.id, fn: pick.fn };
    }
  }
  return out;
}

/** The setup check before Start: one row per role. Start is allowed when no row has problems. */
export function checkSetup(host: ProgramHost, program: Program, binding: Binding): SetupRow[] {
  return Object.entries(program.equipment).map(([role, spec]) => {
    const row: SetupRow = {
      role, kind: spec.kind, label: spec.label, problems: [], warnings: [],
      candidates: host.devices.flatMap((d) => roleFunctions(d.driver).filter((g) => g.kind === spec.kind).map((g) => ({ deviceId: d.id, fn: g.key, text: fnText(d, g.key) }))),
    };
    const b = binding[role];
    const dev = b && host.devices.find((d) => d.id === b.deviceId);
    if (!b || !dev) {
      row.problems.push(row.candidates.length ? 'Choose a unit for this role' : `No ${spec.kind} on the page: add one`);
      return row;
    }
    row.assigned = { ...b, text: fnText(dev, b.fn) };
    if (!dev.connected) row.problems.push(`${dev.label} is not connected`);
    if (spec.prefer?.length && !spec.prefer.includes(dev.driver.model)) row.warnings.push(`The program was made with ${spec.prefer.join(' or ')}; this is ${dev.driver.displayName}`);
    const specs = roleSpecs(dev.driver, b.fn);
    for (const [i, step] of program.steps.entries()) {
      const at = `Step ${i + 1}`;
      let act: RoleAct | undefined;
      try {
        act = normalizeDo(step.do?.[role], dev.driver, b.fn);
      } catch (e) {
        row.problems.push(`${at}: ${(e as Error).message}`);
        continue;
      }
      const g = step.goOnWhen;
      if (g && typeof g === 'object' && 'reading' in g && g.reading.split('.')[0] === role) {
        const key = g.reading.split('.')[1];
        if (!dev.driver.readings.some((r) => r.key === key)) row.problems.push(`${at}: ${dev.label} has no reading "${key}"`);
      }
      if (!act) continue;
      for (const [k, v] of [...Object.entries(act.set), ...Object.entries(act.ramp)]) {
        const sp = dev.driver.setpoints.find((s) => s.key === k);
        if (!sp) {
          row.problems.push(`${at}: ${dev.label} has no setpoint "${k}"`);
          continue;
        }
        if (!specs.setpoints.includes(sp)) row.warnings.push(`${at}: ${sp.label} belongs to another function of ${dev.label}`);
        try {
          dev.checkSetpoint(k, v);
        } catch (e) {
          row.problems.push(`${at}: ${(e as Error).message}`);
        }
      }
      for (const k of [act.on, act.off].filter((x): x is string => !!x)) {
        if (!dev.driver.switches.some((s) => s.key === k)) row.problems.push(`${at}: ${dev.label} has no switch "${k}"`);
      }
      if (act.press && !dev.driver.actions?.some((a) => a.key === act!.press)) row.problems.push(`${at}: ${dev.label} has no button "${act.press}"`);
      if (Object.keys(act.ramp).length && plannedSeconds(step, []) === undefined) row.problems.push(`${at}: a ramp needs a step that goes on after a time`);
    }
    return row;
  });
}

export type RunnerState = 'ready' | 'running' | 'held' | 'finished' | 'stopped';

interface Ramp { dev: DeviceInstance; key: string; from: number; to: number; over: number; last?: number; lastAt: number }
interface Metered { dev: DeviceInstance; role: string; switch: string; counter: string; base: number; ml: number; done: boolean }

const RAMP_EVERY_S = 5;

export class ProgramRunner {
  state: RunnerState = 'ready';
  stepIndex = -1;
  /** Seconds on the current step's clock (stops while held). */
  stepElapsed = 0;
  /** Seconds since Start, holds included. */
  elapsed = 0;
  holdReason?: string;
  /** Problem the current step met (shown with the hold). */
  stepError?: string;
  readonly changed = new Emitter<void>();
  private ramps: Ramp[] = [];
  private metered: Metered[] = [];
  /** Jobs paused by a hold: [device, action to resume | switch to turn on]. */
  private paused: { dev: DeviceInstance; resume?: string; switch: string }[] = [];
  /** The step's roles not yet changed: a hold part way through a step leaves the rest for Resume. */
  private pending: [string, NonNullable<Step['do']>[string]][] = [];
  private ticking = false;
  private offs: (() => void)[] = [];

  constructor(
    readonly host: ProgramHost,
    readonly program: Program,
    readonly binding: Binding,
  ) {}

  get step(): Step | undefined {
    return this.program.steps[this.stepIndex];
  }

  /** The person prompt the current step waits for, if any. */
  get prompt(): { person: string; record?: string[] } | undefined {
    const g = this.step?.goOnWhen;
    return this.state === 'running' && g && typeof g === 'object' && 'person' in g ? g : undefined;
  }

  private dev(role: string): DeviceInstance | undefined {
    const b = this.binding[role];
    return b && this.host.devices.find((d) => d.id === b.deviceId);
  }

  private get roles(): string[] {
    return Object.keys(this.program.equipment);
  }

  private note(text: string): void {
    this.host.note(`Program "${this.program.name}": ${text}`);
  }

  async start(): Promise<void> {
    if (this.state !== 'ready') throw new Error('This run has already started');
    const bad = checkSetup(this.host, this.program, this.binding).filter((r) => r.problems.length);
    if (bad.length) throw new Error(`Not ready: ${bad.map((r) => `${r.role}: ${r.problems[0]}`).join('; ')}`);
    // A safety stop or a person's change to a ramped setpoint on a unit in the run.
    const devs = new Set(this.roles.map((r) => this.dev(r)).filter((d): d is DeviceInstance => !!d));
    for (const d of devs) {
      this.offs.push(d.tripped$.on((text) => void this.hold(`Safety stop: ${text}`)));
      this.offs.push(
        d.acted.on((c) => {
          if (c.source !== 'person' || c.kind !== 'setpoint') return;
          const i = this.ramps.findIndex((r) => r.dev === d && r.key === c.key);
          if (i >= 0) {
            this.ramps.splice(i, 1);
            this.note(`ramp of ${d.label} ${c.key} ended by hand at ${c.value}`);
          }
        }),
      );
    }
    this.state = 'running';
    const where = this.roles.map((r) => `${r} = ${this.dev(r) ? fnText(this.dev(r)!, this.binding[r]!.fn) : '—'}`).join(', ');
    this.note(`started (${where})`);
    await this.enter(0);
  }

  /** Called once a second by the page (tests call it with their own dt). */
  async tick(dt: number): Promise<void> {
    if (this.ticking || (this.state !== 'running' && this.state !== 'held')) return;
    this.ticking = true;
    try {
      this.elapsed += dt;
      if (this.state === 'held') return;
      // A unit in the run dropped off, or was removed from the page: hold.
      for (const r of this.roles) {
        const d = this.dev(r);
        if (this.binding[r] && !d) return void (await this.hold(`the unit for ${r} was removed from the page`));
        if (d && !d.connected) return void (await this.hold(`${d.label} is not connected`));
      }
      this.stepElapsed += dt;
      await this.runRamps();
      await this.runMetered();
      if (this.state === 'running' && this.goOn()) await this.enter(this.stepIndex + 1);
    } finally {
      this.ticking = false;
      this.changed.emit();
    }
  }

  private goOn(): boolean {
    const g = this.step?.goOnWhen;
    if (!g) return true;
    if (g === 'done' || g === 'dose') return this.jobsDone();
    if ('time' in g) return this.stepElapsed >= parseDuration(g.time);
    if ('reading' in g) {
      const [role, key] = g.reading.split('.');
      const v = this.dev(role)?.snapshot.values[key];
      if (v === undefined) return false;
      return g.atLeast !== undefined ? v >= g.atLeast : g.atMost !== undefined ? v <= g.atMost : false;
    }
    return false; // a person confirms (confirm())
  }

  /** Every job in the step is over: app-metered doses reached their volume, and every switch that ends by itself is off. */
  private jobsDone(): boolean {
    if (this.metered.some((m) => !m.done)) return false;
    for (const role of Object.keys(this.step?.do ?? {})) {
      const d = this.dev(role);
      if (!d) continue;
      if (d.driver.switches.some((s) => s.doneText && d.snapshot.switches[s.key])) return false;
    }
    return true;
  }

  private async enter(i: number): Promise<void> {
    this.ramps = [];
    this.metered = [];
    this.stepError = undefined;
    if (i >= this.program.steps.length) {
      this.state = 'finished';
      this.stepIndex = this.program.steps.length;
      this.note(`finished after ${Math.round(this.elapsed)} s`);
      this.dispose();
      return;
    }
    this.stepIndex = i;
    this.stepElapsed = 0;
    const step = this.program.steps[i];
    this.note(`step ${i + 1}${step.name ? ` "${step.name}"` : ''} started; goes on ${describeGoOn(step.goOnWhen)}`);
    this.pending = Object.entries(step.do ?? {});
    await this.applyPending();
  }

  /** Change the step's roles one by one; stop at a hold (Resume carries on with the rest). */
  private async applyPending(): Promise<void> {
    const i = this.stepIndex;
    const step = this.program.steps[i];
    while (this.pending.length) {
      if (this.state !== 'running' || this.stepIndex !== i) return;
      const [role, d] = this.pending.shift()!;
      const dev = this.dev(role);
      if (!dev) continue;
      try {
        const act = normalizeDo(d, dev.driver, this.binding[role]!.fn);
        if (act) await this.apply(role, dev, act, step);
      } catch (e) {
        this.stepError = `${role} (${dev.label}): ${(e as Error).message}`;
        await this.hold(`Step ${i + 1} could not be done: ${this.stepError}. Fix it by hand, then Resume (or Skip the step).`);
        return;
      }
    }
    if (this.state === 'running' && this.stepIndex === i && this.goOn()) {
      // Nothing to wait for (e.g. a step whose jobs ended at once): straight on, without recursion depth issues.
      queueMicrotask(() => void (this.state === 'running' && this.stepIndex === i && this.enter(i + 1)));
    }
  }

  /** Make a role's changes, in this order: setpoints, off, button, on, dose, ramps. */
  private async apply(role: string, dev: DeviceInstance, a: RoleAct, step: Step): Promise<void> {
    for (const [k, v] of Object.entries(a.set)) await dev.setSetpoint(k, v, 'program');
    if (a.off && dev.snapshot.switches[a.off]) await dev.setSwitch(a.off, false, 'program');
    if (a.press) await dev.runAction(a.press, 'program');
    if (a.dose) {
      const spec = mainSpecs(dev.driver, this.binding[role]!.fn).group!.dose!;
      if (dev.snapshot.switches[spec.switch]) throw new Error(`${spec.switch} is already on: a dose needs it off at the start`);
      for (const [k, v] of Object.entries(spec.also ?? {})) await dev.setSetpoint(k, v, 'program');
      await dev.setSetpoint(spec.rate, a.dose.rate, 'program');
      if (spec.volume) {
        await dev.setSetpoint(spec.volume, a.dose.ml, 'program');
      } else {
        const base = dev.snapshot.values[spec.counter!] ?? 0;
        this.metered.push({ dev, role, switch: spec.switch, counter: spec.counter!, base, ml: a.dose.ml, done: false });
      }
      await dev.setSwitch(spec.switch, true, 'program');
    }
    if (a.on && !dev.snapshot.switches[a.on]) await dev.setSwitch(a.on, true, 'program');
    const over = plannedSeconds(step, []);
    for (const [k, to] of Object.entries(a.ramp)) {
      const from = a.from ?? dev.snapshot.setpoints[k] ?? dev.intended[k];
      if (from === undefined) throw new Error(`cannot ramp ${k}: its value now is not known (set it in an earlier step, or give "from")`);
      if (over === undefined) throw new Error('a ramp needs a step that goes on after a time');
      await dev.setSetpoint(k, from, 'program');
      this.ramps.push({ dev, key: k, from, to, over, last: from, lastAt: this.stepElapsed });
    }
  }

  private async runRamps(): Promise<void> {
    for (const r of [...this.ramps]) {
      const sp = r.dev.driver.setpoints.find((s) => s.key === r.key)!;
      const frac = Math.min(1, this.stepElapsed / r.over);
      const step = sp.step || 1;
      const v = Math.round((r.from + (r.to - r.from) * frac) / step) * step;
      const end = frac >= 1;
      if (v === r.last || (!end && this.stepElapsed - r.lastAt < RAMP_EVERY_S)) continue;
      try {
        await r.dev.setSetpoint(r.key, end ? r.to : v, 'program');
        r.last = v;
        r.lastAt = this.stepElapsed;
      } catch (e) {
        await this.hold(`Ramp of ${r.dev.label} ${sp.label} failed: ${(e as Error).message}`);
        return;
      }
      if (end) this.ramps.splice(this.ramps.indexOf(r), 1);
    }
  }

  private async runMetered(): Promise<void> {
    for (const m of this.metered) {
      if (m.done) continue;
      const v = m.dev.snapshot.values[m.counter] ?? m.base;
      if (v - m.base >= m.ml - 1e-9) {
        m.done = true;
        if (m.dev.snapshot.switches[m.switch]) await m.dev.setSwitch(m.switch, false, 'program');
        this.note(`${m.role}: ${m.ml} mL in (${m.dev.label} ${m.counter} ${(v - m.base).toFixed(3)} mL)`);
      }
    }
  }

  /** Hold: the step's clock stops, doses pause, ramps freeze. Heating and stirring stay as they are. */
  async hold(reason = 'Held by a person'): Promise<void> {
    if (this.state !== 'running') return;
    this.state = 'held';
    this.holdReason = reason;
    this.note(`held: ${reason}`);
    for (const role of this.roles) {
      const d = this.dev(role);
      if (!d) continue;
      for (const sw of d.driver.switches) {
        if (!d.snapshot.switches[sw.key]) continue;
        const pause = d.driver.actions?.find((a) => a.pauses === sw.key);
        const resume = d.driver.actions?.find((a) => a.resumes === sw.key);
        const metered = this.metered.find((m) => m.dev === d && m.switch === sw.key && !m.done);
        try {
          if (pause && d.snapshot.values.paused !== 1) {
            await d.runAction(pause.key, 'program');
            this.paused.push({ dev: d, resume: resume?.key, switch: sw.key });
          } else if (metered) {
            await d.setSwitch(sw.key, false, 'program');
            this.paused.push({ dev: d, switch: sw.key });
          }
        } catch (e) {
          this.note(`could not pause ${d.label} ${sw.label}: ${(e as Error).message}`);
        }
      }
    }
    this.changed.emit();
  }

  async resume(): Promise<void> {
    if (this.state !== 'held') return;
    const jobs = this.paused;
    this.paused = [];
    this.state = 'running';
    this.holdReason = undefined;
    this.note('resumed');
    for (const p of jobs) {
      try {
        if (p.resume) await p.dev.runAction(p.resume, 'program');
        else if (p.switch && !p.dev.snapshot.switches[p.switch]) await p.dev.setSwitch(p.switch, true, 'program');
      } catch (e) {
        this.note(`could not resume ${p.dev.label}: ${(e as Error).message}`);
      }
    }
    // The rest of a step a hold interrupted.
    await this.applyPending();
    this.changed.emit();
  }

  /** End the current step now and go on to the next. */
  async skip(): Promise<void> {
    if (this.state !== 'running' && this.state !== 'held') return;
    this.note(`step ${this.stepIndex + 1} skipped by a person`);
    // A job a hold paused belongs to the skipped step: end it (else it would stay paused, and block the next dose).
    for (const p of this.paused) {
      try {
        if (p.dev.snapshot.switches[p.switch]) await p.dev.setSwitch(p.switch, false, 'program');
      } catch (e) {
        this.note(`could not end ${p.dev.label} ${p.switch}: ${(e as Error).message}`);
      }
    }
    this.paused = [];
    this.pending = [];
    this.state = 'running';
    this.holdReason = undefined;
    await this.enter(this.stepIndex + 1);
    this.changed.emit();
  }

  /** A person confirms the step's prompt; recorded values go into the recording as a note. */
  async confirm(values: Record<string, string> = {}): Promise<void> {
    const p = this.prompt;
    if (!p) return;
    const rec = Object.entries(values).filter(([, v]) => v.trim()).map(([k, v]) => `${k} = ${v.trim()}`).join(', ');
    this.note(`"${p.person}" confirmed${rec ? `: ${rec}` : ''}`);
    await this.enter(this.stepIndex + 1);
    this.changed.emit();
  }

  /**
   * Stop the run: each role does its onAbort ("off": its switches off; "keep"; default off for pumps).
   * `alreadyStopped`: Stop all already switched everything off.
   */
  async stop(why = 'stopped by a person', alreadyStopped = false): Promise<void> {
    if (this.state !== 'running' && this.state !== 'held') return;
    this.state = 'stopped';
    this.note(why);
    if (!alreadyStopped) {
      for (const role of this.roles) {
        const d = this.dev(role);
        if (!d) continue;
        const kind = this.program.equipment[role].kind;
        const what = this.program.onAbort?.[role] ?? (/pump/.test(kind) ? 'off' : 'keep');
        if (what !== 'off') continue;
        for (const sw of roleSpecs(d.driver, this.binding[role]!.fn).switches) {
          if (!d.snapshot.switches[sw.key]) continue;
          try {
            await d.setSwitch(sw.key, false, 'program');
          } catch (e) {
            this.note(`could not switch ${d.label} ${sw.label} off: ${(e as Error).message}`);
          }
        }
      }
    }
    this.dispose();
    this.changed.emit();
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs = [];
  }
}
