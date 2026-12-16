// "Save recording as program" (DESIGN §6 "Manual sessions → methods", D74): every change a person, a program or a
// unit made becomes part of a step, and a step goes on after the time until the next change (or when the jobs it
// started are done, if they ended by themselves first). The result is a normal program: check and edit it before
// running it (e.g. wait for a temperature instead of a time).

import type { Run } from './app';
import { FORMAT, denormalize, fmtDuration, roleFunction, type Program, type RoleAct, type Step } from './program';
import type { ChangeRecord, DeviceDriver } from './types';

/** Changes closer together than this are one step. */
export const CLUSTER_S = 3;
/** A gap after a job ended by itself longer than this gets its own waiting step. */
const AFTER_DONE_S = 5;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/ (\w)/g, (_, c: string) => c.toUpperCase()) || 'unit';

/** Notes the app writes itself (not a person's): left out of step names. */
const SYSTEM_NOTE = /^(Recording |New recording|Page reloaded|Program "|Stop all pressed|Recording started)/;

export function recordingToProgram(
  run: Run,
  driverOf: (deviceId: string) => DeviceDriver | undefined,
  name?: string,
  /** Told which unit and function each role came from (to fill the roles with the same units). */
  onRole?: (role: string, deviceId: string, fn: string) => void,
): Program {
  const roles = new Map<string, { role: string; deviceId: string; fn: string; driver: DeviceDriver }>();
  const roleOf = (c: ChangeRecord) => {
    const driver = driverOf(c.deviceId);
    if (!driver) return undefined;
    const fn = roleFunction(driver, c.fn) ?? c.fn ?? '';
    const g = driver.groups?.find((x) => x.key === fn);
    if (!g?.kind) return undefined;
    const id = `${c.deviceId}/${fn}`;
    if (!roles.has(id)) {
      const dev = run.devices.find((d) => d.id === c.deviceId);
      let role = slug(`${dev?.label ?? c.deviceId} ${g.label}`);
      while ([...roles.values()].some((r) => r.role === role)) role += '2';
      roles.set(id, { role, deviceId: c.deviceId, fn, driver });
    }
    return roles.get(id)!;
  };

  // Switches that ended by themselves (a dose finished): not steps, but they tell a step to wait for "done".
  const doneSwitch = (c: ChangeRecord) => c.kind === 'switch' && c.value === 0 && c.source === 'unit' && !!driverOf(c.deviceId)?.switches.find((s) => s.key === c.key)?.doneText;
  const all = run.changes.filter((c) => c.source !== 'safety');
  const ends = all.filter(doneSwitch);
  // How a unit is set up (the tubing fitted) belongs to the unit, not to the program.
  const isSetup = (c: ChangeRecord) => c.kind === 'setpoint' && !!driverOf(c.deviceId)?.setpoints.find((s) => s.key === c.key)?.persist;
  const changes = all.filter((c) => !doneSwitch(c) && !isSetup(c) && roleOf(c));

  // Values the app only keeps (a dose volume, rates) do nothing until used: carry them to the role's next change.
  const isLocal = (c: ChangeRecord) => c.kind === 'setpoint' && !!driverOf(c.deviceId)?.setpoints.find((s) => s.key === c.key)?.local;
  const carried: ChangeRecord[] = [];
  const moved: ChangeRecord[] = [];
  for (const c of changes) {
    if (isLocal(c)) {
      carried.push(c);
      continue;
    }
    const r = roleOf(c)!;
    for (const k of carried.filter((x) => roleOf(x) === r)) moved.push({ ...k, t: c.t });
    for (let i = carried.length - 1; i >= 0; i--) if (roleOf(carried[i]) === r) carried.splice(i, 1);
    moved.push(c);
  }
  moved.push(...carried); // values set and never used: a last step keeps them
  moved.sort((a, b) => a.t - b.t);

  // Steps: changes close together; a second button press on the same role starts a new step.
  const clusters: ChangeRecord[][] = [];
  for (const c of moved) {
    const cur = clusters.at(-1);
    const sameRolePress = cur?.some((x) => x.kind === 'action' && c.kind === 'action' && roleOf(x) === roleOf(c));
    if (cur && (c.t - cur[0].t) / 1000 <= CLUSTER_S && !sameRolePress) cur.push(c);
    else clusters.push([c]);
  }

  const notes = run.notes.filter((n) => !SYSTEM_NOTE.test(n.text) && !run.devices.some((d) => n.text.startsWith(`${d.label}: `)));
  const steps: Step[] = [];
  let noteAt = 0;
  for (const [i, cl] of clusters.entries()) {
    const t0 = cl[0].t;
    const next = clusters[i + 1]?.[0].t;
    const acts = new Map<string, RoleAct>();
    for (const c of cl) {
      const r = roleOf(c)!;
      const a = acts.get(r.role) ?? { set: {}, ramp: {} };
      if (c.kind === 'setpoint' && c.value !== undefined) a.set[c.key] = c.value;
      else if (c.kind === 'switch') {
        if (c.value) {
          a.on = c.key;
          if (a.off === c.key) delete a.off;
        } else {
          a.off = c.key;
          if (a.on === c.key) delete a.on;
        }
      } else if (c.kind === 'action') a.press = c.key;
      acts.set(r.role, a);
    }
    const doIt: Step['do'] = {};
    for (const [role, a] of acts) {
      const r = [...roles.values()].find((x) => x.role === role)!;
      doIt[role] = denormalize(a, r.driver, r.fn);
    }
    // A person's note just before (or during) this step names it.
    const named = notes.filter((n, k) => k >= noteAt && n.t <= (cl.at(-1)!.t + 1000));
    noteAt += named.length;
    const step: Step = { name: named.map((n) => n.text).join('; ') || undefined, do: doIt };
    // Jobs started or running in this step that ended by themselves before the next change: wait for them.
    const ended = ends.filter((e) => e.t > t0 && (next === undefined || e.t <= next) && cl.some((c) => c.deviceId === e.deviceId));
    if (ended.length) {
      step.goOnWhen = 'done';
      steps.push(step);
      const lastEnd = Math.max(...ended.map((e) => e.t));
      if (next !== undefined && (next - lastEnd) / 1000 > AFTER_DONE_S) steps.push({ name: 'Wait', goOnWhen: { time: fmtDuration(Math.round((next - lastEnd) / 1000)) } });
    } else {
      step.goOnWhen = { time: fmtDuration(Math.max(1, Math.round(((next ?? t0 + 1000) - t0) / 1000))) };
      steps.push(step);
    }
  }

  const equipment: Program['equipment'] = {};
  for (const r of roles.values()) {
    onRole?.(r.role, r.deviceId, r.fn);
    const g = r.driver.groups!.find((x) => x.key === r.fn)!;
    const dev = run.devices.find((d) => d.id === r.deviceId);
    equipment[r.role] = { kind: g.kind!, label: `${dev?.label ?? r.deviceId} › ${g.label}`, prefer: [r.driver.model] };
  }
  const when = new Date(run.startedAt);
  const safety = run.changes.filter((c) => c.source === 'safety');
  return {
    format: FORMAT,
    name: name ?? `Recording of ${when.toLocaleString()}`,
    description:
      `Made from the recording started ${when.toISOString()}: ${changes.length} changes. Check every step before running it.` +
      (safety.length ? ` Safety stops during the recording (not in the steps): ${safety.map((s) => s.text).join('; ')}.` : ''),
    created: new Date().toISOString().slice(0, 10),
    equipment,
    steps: steps.length ? steps : [{ name: 'Nothing was changed in this recording', goOnWhen: { time: '1 s' } }],
    derivedFrom: { recording: when.toISOString() },
  };
}
