// The Program card (D74): make a program from scratch or from a recording, keep it in a list in this browser or
// as a .reactor.json file, check which unit fills each role, and run it with Hold, Skip and Stop.
// The table is the program: one row per step, one column per role. Click a row to edit the step.

import type { App } from '../core/app';
import type { DeviceDriver } from '../core/types';
import { currentModel, drivers, getDriver } from '../modules';
import {
  FORMAT, denormalize, describeGoOn, fmtDuration, mainSpecs, newProgram, normalizeDo, parseDuration, parseProgram, renameModels,
  plannedSeconds, roleFunctions, roleSpecs, type GoOn, type Program, type RoleAct, type RoleDo, type Step,
} from '../core/program';
import { ProgramRunner, checkSetup, suggestBinding, type Binding } from '../core/programRunner';
import { recordingToProgram } from '../core/recordingToProgram';
import { download, h, openDialog, toast } from './dom';

const CURRENT_KEY = 'reactor-control.program';
const LIBRARY_KEY = 'reactor-control.programs';

interface Saved {
  program: Program;
  binding?: Binding;
  savedAt: number;
}

const load = <T,>(key: string): T | undefined => {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : undefined;
  } catch {
    return undefined;
  }
};
const store = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked */
  }
};

/** Function kinds in words. */
const KIND_TEXT: Record<string, string> = {
  hotplate: 'Hotplate (heating)',
  'magnetic-stirrer': 'Stirring (hotplate)',
  'overhead-stirrer': 'Overhead stirrer',
  balance: 'Balance',
  thermometer: 'Temperature probe',
  'pump-channel': 'Pump',
  'syringe-pump': 'Syringe pump',
};

/** Every function kind a module declares, for "Add role". */
const ALL_KINDS = [...new Set(drivers.flatMap((d) => roleFunctions(d).map((g) => g.kind!)))];

export function programPanel(app: App) {
  const cur = load<Saved>(CURRENT_KEY);
  let prog: Program = cur?.program ? renameModels(cur.program, currentModel) : newProgram();
  let binding: Binding = cur?.binding ?? {};
  let runner: ProgramRunner | undefined;
  let timer: number | undefined;

  /** A role as people read it: its label, else its short name. */
  const roleName = (role: string) => prog.equipment[role]?.label ?? role;
  const save = () => store(CURRENT_KEY, { program: prog, binding, savedAt: Date.now() } satisfies Saved);
  const running = () => runner?.state === 'running' || runner?.state === 'held';

  /** The unit (or, with none yet, a module of that kind) a role uses, and the function. */
  function roleTarget(role: string): { driver?: DeviceDriver; fn?: string; label: string } {
    const b = binding[role];
    const dev = b && app.devices.find((d) => d.id === b.deviceId);
    if (dev && b) return { driver: dev.driver, fn: b.fn, label: dev.label };
    const spec = prog.equipment[role];
    const drv = (spec?.prefer ?? []).map((m) => drivers.find((d) => d.model === m)).find(Boolean) ?? drivers.find((d) => roleFunctions(d).some((g) => g.kind === spec?.kind));
    const fn = drv && roleFunctions(drv).find((g) => g.kind === spec?.kind)?.key;
    return { driver: drv, fn, label: drv?.displayName ?? '—' };
  }

  function cellText(role: string, d: RoleDo | undefined): string {
    if (d === undefined || d === 'keep') return '·';
    const t = roleTarget(role);
    if (!t.driver || !t.fn) return JSON.stringify(d);
    let a: RoleAct | undefined;
    try {
      a = normalizeDo(d, t.driver, t.fn);
    } catch (e) {
      return `⚠ ${(e as Error).message}`;
    }
    if (!a) return '·';
    const drv = t.driver;
    const sp = (k: string) => drv.setpoints.find((s) => s.key === k);
    const sw = (k: string) => drv.switches.find((s) => s.key === k)?.label ?? k;
    const parts: string[] = [];
    for (const [k, v] of Object.entries(a.set)) parts.push(`${sp(k)?.label ?? k} ${v}${sp(k)?.unit ? ` ${sp(k)!.unit}` : ''}`);
    for (const [k, v] of Object.entries(a.ramp)) parts.push(`${sp(k)?.label ?? k} → ${v}${sp(k)?.unit ? ` ${sp(k)!.unit}` : ''} (ramp)`);
    if (a.off) parts.push(`${sw(a.off)} off`);
    if (a.press) parts.push(`press ${drv.actions?.find((x) => x.key === a!.press)?.label ?? a.press}`);
    if (a.dose) parts.push(`dose ${a.dose.ml} mL at ${a.dose.rate} mL/min`);
    if (a.on) parts.push(`${sw(a.on)} on`);
    return parts.join(' · ');
  }

  // ---------- layout ----------
  const nameIn = h('input', { type: 'text', class: 'prog-name', 'aria-label': 'Program name' }) as HTMLInputElement;
  nameIn.addEventListener('change', () => {
    prog.name = nameIn.value.trim() || 'Untitled program';
    save();
    summaryName.textContent = prog.name;
  });
  const summaryName = h('span', { class: 'prog-summary-name' });
  const stateChip = h('span', { class: 'prog-state' });
  const toolbar = h('details', { class: 'menu prog-menu' });
  const rolesEl = h('div', { class: 'prog-roles' });
  const stepsEl = h('div', { class: 'prog-steps' });
  const runEl = h('div', { class: 'prog-run' });
  // Folded until someone uses it (remembered); it opens by itself while a program runs.
  const OPEN_KEY = 'reactor-control.programOpen';
  const el = h(
    'details',
    { class: 'card program-card', open: load<boolean>(OPEN_KEY) ?? false },
    h('summary', {}, h('h2', {}, 'Program'), summaryName, stateChip, h('span', { class: 'hint' }, 'Run steps on the units by themselves, or repeat what you did.')),
    h('div', { class: 'prog-head' }, h('label', { class: 'prog-name-label' }, 'Name', nameIn), toolbar),
    stepsEl,
    rolesEl,
    runEl,
  ) as HTMLDetailsElement;
  el.addEventListener('toggle', () => store(OPEN_KEY, el.open));

  function render() {
    el.hidden = !app.devices.length && !running();
    if (running()) el.open = true;
    nameIn.value = prog.name;
    summaryName.textContent = prog.name;
    nameIn.disabled = running();
    renderTools();
    renderRoles();
    renderSteps();
    renderRun();
  }

  function setProgram(p: Program, b?: Binding) {
    renameModels(p, currentModel);
    if (running()) return toast('Stop the program first.', 'error');
    prog = p;
    binding = suggestBinding(app, prog, b ?? binding);
    runner = undefined;
    save();
    render();
  }

  // ---------- toolbar: new, files, list, from recording ----------
  function renderTools() {
    const lib = load<Saved[]>(LIBRARY_KEY) ?? [];
    const disabled = running();
    const fileIn = h('input', { type: 'file', accept: '.json,.reactor.json,application/json', hidden: true }) as HTMLInputElement;
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      if (!f) return;
      try {
        setProgram(parseProgram(await f.text()));
        toast(`Opened ${f.name}`);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    });
    const item = (label: string, fn: () => void, off = disabled) =>
      h('button', { type: 'button', disabled: off, onclick: () => { toolbar.open = false; fn(); } }, label);
    toolbar.replaceChildren(
      h('summary', { class: 'prog-menu-btn', 'aria-label': 'Program menu' }, 'Programs ▾'),
      h('div', { class: 'menu-items' },
        item('Repeat what I just did (from this recording)', () => fromRecording(app.run)),
        app.previous ? item('From the previous recording', () => fromRecording(app.previous)) : '',
        item('New, empty program', () => confirm('Start a new, empty program? The one shown now is kept only if you saved it.') && setProgram(newProgram())),
        item('Save in this browser', () => {
          const all = (load<Saved[]>(LIBRARY_KEY) ?? []).filter((s) => s.program.name !== prog.name);
          all.unshift({ program: prog, binding, savedAt: Date.now() });
          store(LIBRARY_KEY, all.slice(0, 50));
          toast(`"${prog.name}" saved. Open it again from Programs ▾.`);
          renderTools();
        }),
        item('Open a file…', () => fileIn.click()),
        item('Download as a file', () => download(`${prog.name.replace(/[^\w\- ]+/g, '').trim() || 'program'}.reactor.json`, JSON.stringify(prog, null, 2), 'application/json'), false),
        lib.length ? h('div', { class: 'menu-sep' }, 'Saved in this browser') : '',
        ...lib.slice(0, 12).map((s) => item(`${s.program.name}`, () => setProgram(structuredClone(s.program), s.binding))),
      ),
      fileIn,
    );
  }

  function fromRecording(run: typeof app.run) {
    if (!run) return toast('There is no recording yet: add a unit.', 'error');
    // Fill each role with the unit it came from, when that unit is still on the page.
    const b: Binding = {};
    const p = recordingToProgram(run, (id) => {
      const d = run.devices.find((x) => x.id === id);
      try {
        return d ? getDriver(d.model) : undefined;
      } catch {
        return undefined;
      }
    }, undefined, (role, deviceId, fn) => {
      if (app.devices.some((d) => d.id === deviceId)) b[role] = { deviceId, fn };
    });
    if (!Object.keys(p.equipment).length) return toast('Nothing in this recording can be a program step yet (no changes to a setpoint, switch or button).', 'error');
    setProgram(p, b);
    toast(`Made "${p.name}" with ${p.steps.length} steps. Check each step, then save it.`);
  }

  // ---------- roles ----------
  function renderRoles() {
    const rows = checkSetup(app, prog, binding);
    const disabled = running();
    rolesEl.replaceChildren(
      h('h3', {}, 'Units it uses'),
      h('table', { class: 'prog-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'In the program'), h('th', {}, 'Unit on this page'), h('th', {}, 'Ready?'), h('th', {}, ''))),
        h('tbody', {}, ...rows.map((r) => {
          const sel = h('select', { 'aria-label': `Unit for ${r.role}`, disabled },
            h('option', { value: '' }, r.candidates.length ? 'Choose…' : 'None on the page'),
            ...r.candidates.map((c) => h('option', { value: `${c.deviceId}/${c.fn}`, selected: r.assigned?.deviceId === c.deviceId && r.assigned?.fn === c.fn }, c.text)),
          ) as HTMLSelectElement;
          sel.addEventListener('change', () => {
            const [deviceId, fn] = sel.value.split('/');
            binding[r.role] = sel.value ? { deviceId, fn } : undefined;
            save();
            render();
          });
          const status = r.problems.length ? h('span', { class: 'bad' }, `✗ ${r.problems.join(' · ')}`) : r.warnings.length ? h('span', { class: 'warn' }, `⚠ ${r.warnings.join(' · ')}`) : h('span', { class: 'good' }, '✓ Ready');
          return h('tr', {},
            h('td', {}, h('strong', {}, roleName(r.role)), r.label ? '' : h('div', { class: 'sub' }, KIND_TEXT[r.kind] ?? r.kind)),
            h('td', {}, sel),
            h('td', { class: 'prog-check' }, status),
            h('td', {}, h('button', { type: 'button', class: 'icon', title: `Remove role ${r.role}`, 'aria-label': `Remove role ${r.role}`, disabled, onclick: () => removeRole(r.role) }, '✕')),
          );
        })),
      ),
      h('div', { class: 'prog-row-tools' }, h('button', { type: 'button', disabled, onclick: () => addRole() }, '+ Use another unit')),
    );
  }

  function addRole() {
    const onPage = [...new Set(app.devices.flatMap((d) => roleFunctions(d.driver).map((g) => g.kind!)))];
    void openDialog('Use another unit', (close) => {
      const name = h('input', { type: 'text', placeholder: 'e.g. heater, stirrer, reagentA', required: true }) as HTMLInputElement;
      const kind = h('select', {}, ...[...onPage, ...ALL_KINDS.filter((k) => !onPage.includes(k))].map((k) => h('option', { value: k }, `${KIND_TEXT[k] ?? k}${onPage.includes(k) ? '' : ' (none on the page)'}`))) as HTMLSelectElement;
      const label = h('input', { type: 'text', placeholder: 'optional, e.g. Reagent A (1 M NaOH)' }) as HTMLInputElement;
      return h('form', { class: 'form', onsubmit: (e: Event) => {
        e.preventDefault();
        const role = name.value.trim().replace(/\s+/g, '');
        if (!role || prog.equipment[role]) return toast('Give the role a new, short name.', 'error');
        prog.equipment[role] = { kind: kind.value, label: label.value.trim() || undefined };
        binding = suggestBinding(app, prog, binding);
        save();
        close();
        render();
      } },
      h('label', {}, 'Kind of unit', kind), h('label', {}, 'Short name used in the steps', name), h('label', {}, 'Label (optional)', label),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Add')));
    });
  }

  function removeRole(role: string) {
    const used = prog.steps.some((s) => s.do?.[role] !== undefined);
    if (!confirm(used ? `Remove role "${role}" and what it does in every step?` : `Remove role "${role}"?`)) return;
    delete prog.equipment[role];
    delete binding[role];
    for (const s of prog.steps) if (s.do) delete s.do[role];
    save();
    render();
  }

  // ---------- steps ----------
  function renderSteps() {
    const roles = Object.keys(prog.equipment);
    const disabled = running();
    let at = 0;
    const rows = prog.steps.map((s, i) => {
      const acts = roles.map((r) => {
        const t = roleTarget(r);
        try {
          return t.driver && t.fn ? normalizeDo(s.do?.[r], t.driver, t.fn) : undefined;
        } catch {
          return undefined;
        }
      });
      const secs = plannedSeconds(s, acts);
      at += secs ?? 0;
      const now = runner && runner.stepIndex === i && running();
      const done = runner && (runner.stepIndex > i || runner.state === 'finished');
      const tool = (label: string, title: string, fn: () => void, off = false) => h('button', { type: 'button', class: 'icon', title, 'aria-label': `${title} (step ${i + 1})`, disabled: disabled || off, onclick: (e: Event) => { e.stopPropagation(); fn(); } }, label);
      return h('tr', { class: `${now ? 'now' : ''} ${done ? 'done' : ''}`, onclick: () => !disabled && editStep(i), title: disabled ? '' : 'Click to edit this step' },
        h('td', { class: 'num' }, String(i + 1)),
        h('td', {}, h('strong', {}, s.name || `Step ${i + 1}`)),
        ...roles.map((r) => h('td', { class: s.do?.[r] === undefined || s.do?.[r] === 'keep' ? 'keep' : '' }, cellText(r, s.do?.[r]))),
        h('td', {}, describeGoOn(s.goOnWhen), secs !== undefined && !(s.goOnWhen && typeof s.goOnWhen === 'object' && 'time' in s.goOnWhen) ? h('div', { class: 'sub' }, `~${fmtDuration(Math.round(secs))}`) : false),
        h('td', { class: 'tools' },
          tool('↑', 'Move up', () => move(i, -1), i === 0),
          tool('↓', 'Move down', () => move(i, 1), i === prog.steps.length - 1),
          tool('+', 'Insert a step after', () => insert(i + 1)),
          tool('✕', 'Delete', () => del(i), prog.steps.length === 1),
        ),
      );
    });
    stepsEl.replaceChildren(
      h('h3', {}, 'Steps', h('span', { class: 'hint' }, ` · about ${fmtDuration(Math.round(at))} · click a step to change it`)),
      h('div', { class: 'prog-scroll' },
        h('table', { class: 'prog-table prog-steps-table' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Step'), ...roles.map((r) => h('th', {}, roleName(r))), h('th', {}, 'Next step'), h('th', {}, ''))),
          h('tbody', {}, ...rows),
        ),
      ),
      h('div', { class: 'prog-row-tools' }, h('button', { type: 'button', disabled, onclick: () => insert(prog.steps.length) }, '+ Add step')),
    );
  }

  const move = (i: number, d: number) => {
    const [s] = prog.steps.splice(i, 1);
    prog.steps.splice(i + d, 0, s);
    save();
    render();
  };
  const insert = (i: number) => {
    prog.steps.splice(i, 0, { name: `Step ${i + 1}`, goOnWhen: { time: '1 min' } });
    save();
    render();
    editStep(i);
  };
  const del = (i: number) => {
    if (!confirm(`Delete step ${i + 1}${prog.steps[i].name ? ` "${prog.steps[i].name}"` : ''}?`)) return;
    prog.steps.splice(i, 1);
    save();
    render();
  };

  /** The step editor: name, what each role does, when to go on. */
  function editStep(i: number) {
    const step = prog.steps[i];
    void openDialog(`Step ${i + 1}`, (close) => {
      const name = h('input', { type: 'text', value: step.name ?? '' }) as HTMLInputElement;
      const roleEds = Object.keys(prog.equipment).map((role) => roleEditor(role, step.do?.[role]));
      const go = goOnEditor(step.goOnWhen);
      const err = h('p', { class: 'error-text', role: 'alert' });
      return h('form', { class: 'form prog-step-form', onsubmit: (e: Event) => {
        e.preventDefault();
        try {
          const d: Record<string, RoleDo> = {};
          for (const r of roleEds) {
            const v = r.value();
            if (v !== undefined && v !== 'keep') d[r.role] = v;
          }
          const next: Step = { name: name.value.trim() || undefined, do: Object.keys(d).length ? d : undefined, goOnWhen: go.value() };
          if (step.estimate) next.estimate = step.estimate;
          prog.steps[i] = next;
          // A quick check now, so a mistake shows here and not at Start.
          parseProgram(JSON.stringify(prog));
          save();
          close();
          render();
        } catch (x) {
          err.textContent = (x as Error).message;
        }
      } },
      h('label', {}, 'Name', name),
      ...roleEds.map((r) => r.el),
      go.el,
      err,
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save step')));
    });
  }

  function roleEditor(role: string, d: RoleDo | undefined) {
    const t = roleTarget(role);
    const field = h('fieldset', { class: 'prog-role-ed' }, h('legend', {}, `${role}`, h('span', { class: 'sub' }, ` · ${t.label}`)));
    if (!t.driver || !t.fn) {
      // No module for this kind: edit the step entry as text.
      const raw = h('input', { type: 'text', value: d === undefined ? '' : JSON.stringify(d) }) as HTMLInputElement;
      field.append(raw);
      return { role, el: field, value: (): RoleDo | undefined => (raw.value.trim() ? (JSON.parse(raw.value) as RoleDo) : undefined) };
    }
    const drv = t.driver;
    const fn = t.fn;
    const specs = roleSpecs(drv, fn);
    const main = mainSpecs(drv, fn);
    let a: RoleAct | undefined;
    try {
      a = normalizeDo(d, drv, fn);
    } catch {
      a = undefined;
    }
    const modes: [string, string][] = [['keep', 'Keep as before'], ['set', 'Set'], ['ramp', 'Ramp to'], ['on', 'Switch on'], ['off', 'Switch off']];
    if (main.group?.dose) modes.push(['dose', 'Dose a volume']);
    if (specs.actions.length) modes.push(['press', 'Press a button']);
    const initial = !a ? 'keep' : a.dose ? 'dose' : Object.keys(a.ramp).length ? 'ramp' : a.press ? 'press' : Object.keys(a.set).length ? 'set' : a.off ? 'off' : a.on ? 'on' : 'keep';
    const mode = h('select', { 'aria-label': `What ${role} does` }, ...modes.map(([v, l]) => h('option', { value: v, selected: v === initial }, l))) as HTMLSelectElement;
    const body = h('div', { class: 'prog-role-body' });
    const num = (v?: number, placeholder = '') => h('input', { type: 'number', step: 'any', value: v ?? '', placeholder }) as HTMLInputElement;
    const swSel = (sel?: string) => h('select', {}, ...specs.switches.map((s) => h('option', { value: s.key, selected: s.key === (sel ?? main.switch) }, s.label))) as HTMLSelectElement;
    let read: () => RoleAct | undefined = () => undefined;
    const draw = () => {
      body.replaceChildren();
      const m = mode.value;
      if (m === 'keep') read = () => undefined;
      if (m === 'set') {
        const ins = specs.setpoints.filter((s) => !s.hidden || s.key === 'port').map((s) => ({ s, i: num(a?.set[s.key]) }));
        const onBox = h('input', { type: 'checkbox', checked: !!a?.on }) as HTMLInputElement;
        const onSel = swSel(a?.on);
        body.append(
          ...ins.map(({ s, i }) => h('label', { class: 'inline' }, `${s.label}${s.unit ? ` (${s.unit})` : ''}`, i)),
          h('p', { class: 'sub' }, 'Leave a box empty to keep that value.'),
          specs.switches.length ? h('label', { class: 'check' }, onBox, 'then switch on', onSel) : '',
        );
        read = () => {
          const set: Record<string, number> = {};
          for (const { s, i } of ins) if (i.value.trim() !== '') set[s.key] = Number(i.value);
          if (!Object.keys(set).length && !onBox.checked) return undefined;
          return { set, ramp: {}, on: onBox.checked ? onSel.value : undefined };
        };
      }
      if (m === 'ramp') {
        const ramped = Object.keys(a?.ramp ?? {})[0];
        const sp = h('select', {}, ...specs.setpoints.filter((s) => !s.local && !s.hidden).map((s) => h('option', { value: s.key, selected: s.key === (ramped ?? main.setpoint) }, `${s.label} (${s.unit})`))) as HTMLSelectElement;
        const to = num(ramped ? a!.ramp[ramped] : undefined);
        const from = num(a?.from, 'the value now');
        body.append(h('label', { class: 'inline' }, 'Setpoint', sp), h('label', { class: 'inline' }, 'to', to), h('label', { class: 'inline' }, 'from', from), h('p', { class: 'sub' }, 'Over the step’s time: the step must go on after a time.'));
        read = () => {
          if (to.value.trim() === '') throw new Error(`${role}: give the ramp's end value`);
          return { set: {}, ramp: { [sp.value]: Number(to.value) }, from: from.value.trim() === '' ? undefined : Number(from.value), on: main.switch };
        };
      }
      if (m === 'on' || m === 'off') {
        const s = swSel(m === 'on' ? a?.on : a?.off);
        body.append(h('label', { class: 'inline' }, 'Switch', s));
        read = () => (m === 'on' ? { set: {}, ramp: {}, on: s.value } : { set: {}, ramp: {}, off: s.value });
      }
      if (m === 'dose') {
        const ml = num(a?.dose?.ml);
        const rate = num(a?.dose?.rate);
        body.append(h('label', { class: 'inline' }, 'Volume (mL)', ml), h('label', { class: 'inline' }, 'Rate (mL/min)', rate), h('p', { class: 'sub' }, 'Set the step to go on when its jobs are done to wait until the dose is in.'));
        read = () => {
          if (!(Number(ml.value) > 0) || !(Number(rate.value) > 0)) throw new Error(`${role}: a dose needs a volume and a rate`);
          return { set: {}, ramp: {}, dose: { ml: Number(ml.value), rate: Number(rate.value) } };
        };
      }
      if (m === 'press') {
        const s = h('select', {}, ...specs.actions.map((x) => h('option', { value: x.key, selected: x.key === a?.press }, x.label))) as HTMLSelectElement;
        body.append(h('label', { class: 'inline' }, 'Button', s));
        read = () => ({ set: {}, ramp: {}, press: s.value });
      }
    };
    mode.addEventListener('change', draw);
    draw();
    field.append(mode, body);
    return {
      role,
      el: field,
      value: (): RoleDo | undefined => {
        const act = read();
        return act ? denormalize(act, drv, fn) : undefined;
      },
    };
  }

  function goOnEditor(g: GoOn | undefined) {
    const kinds: [string, string][] = [['time', 'After a time'], ['reading', 'When a reading reaches'], ['person', 'When a person confirms'], ['done', 'When its jobs are done (a dose is in, a purge ends)']];
    const initial = !g ? 'time' : g === 'done' || g === 'dose' ? 'done' : 'time' in g ? 'time' : 'reading' in g ? 'reading' : 'person';
    const sel = h('select', {}, ...kinds.map(([v, l]) => h('option', { value: v, selected: v === initial }, l))) as HTMLSelectElement;
    const body = h('div', { class: 'prog-role-body' });
    let read: () => GoOn = () => 'done';
    const draw = () => {
      body.replaceChildren();
      if (sel.value === 'time') {
        const t = h('input', { type: 'text', value: g && typeof g === 'object' && 'time' in g ? String(g.time) : '1 min', placeholder: '90 s, 5 min, 1.5 h' }) as HTMLInputElement;
        body.append(h('label', { class: 'inline' }, 'Time', t));
        read = () => {
          parseDuration(t.value);
          return { time: t.value.trim() };
        };
      } else if (sel.value === 'reading') {
        const opts = Object.keys(prog.equipment).flatMap((role) => {
          const t = roleTarget(role);
          return t.driver && t.fn ? roleSpecs(t.driver, t.fn).readings.filter((r) => !r.hidden).map((r) => ({ v: `${role}.${r.key}`, l: `${role} ${r.label} (${r.unit})` })) : [];
        });
        const cur = g && typeof g === 'object' && 'reading' in g ? g : undefined;
        const r = h('select', {}, ...opts.map((o) => h('option', { value: o.v, selected: o.v === cur?.reading }, o.l))) as HTMLSelectElement;
        const cmp = h('select', {}, h('option', { value: 'atLeast', selected: cur?.atMost === undefined }, 'at least'), h('option', { value: 'atMost', selected: cur?.atMost !== undefined }, 'at most')) as HTMLSelectElement;
        const v = h('input', { type: 'number', step: 'any', value: cur?.atLeast ?? cur?.atMost ?? '' }) as HTMLInputElement;
        body.append(h('label', { class: 'inline' }, 'Reading', r), h('label', { class: 'inline' }, 'is', cmp), h('label', { class: 'inline' }, 'Value', v));
        read = () => {
          if (!r.value) throw new Error('No role has a reading to wait for');
          if (v.value.trim() === '') throw new Error('Give the value to wait for');
          return cmp.value === 'atLeast' ? { reading: r.value, atLeast: Number(v.value) } : { reading: r.value, atMost: Number(v.value) };
        };
      } else if (sel.value === 'person') {
        const cur = g && typeof g === 'object' && 'person' in g ? g : undefined;
        const text = h('input', { type: 'text', value: cur?.person ?? '', placeholder: 'e.g. Add 5.0 g substrate through the side neck' }) as HTMLInputElement;
        const rec = h('input', { type: 'text', value: (cur?.record ?? []).join(', '), placeholder: 'optional, e.g. mass added (g)' }) as HTMLInputElement;
        body.append(h('label', { class: 'inline' }, 'Ask', text), h('label', { class: 'inline' }, 'Values to record', rec));
        read = () => {
          if (!text.value.trim()) throw new Error('Say what the person should do');
          const record = rec.value.split(',').map((x) => x.trim()).filter(Boolean);
          return record.length ? { person: text.value.trim(), record } : { person: text.value.trim() };
        };
      } else read = () => 'done';
    };
    sel.addEventListener('change', draw);
    draw();
    return { el: h('fieldset', { class: 'prog-role-ed' }, h('legend', {}, 'Go on to the next step'), sel, body), value: () => read() };
  }

  // ---------- running ----------
  let promptCache: { step: number; el: HTMLElement } | undefined;
  let statusClock: HTMLElement | undefined;
  /** "· 12 s of 5 min · goes on after 5 min" for the running step. */
  function clockText(): string {
    const r = runner!;
    const g = r.step?.goOnWhen;
    const total = g && typeof g === 'object' && 'time' in g ? parseDuration(g.time) : undefined;
    return ` · ${fmtDuration(Math.round(r.stepElapsed))}${total ? ` of ${fmtDuration(total)}` : ''} · next step ${describeGoOn(g)}`;
  }
  function renderRun() {
    const r = runner;
    const rows = checkSetup(app, prog, binding);
    const problems = rows.filter((x) => x.problems.length);
    stateChip.textContent = !r || r.state === 'ready' ? '' : r.state === 'running' ? 'Running' : r.state === 'held' ? 'Held' : r.state === 'finished' ? 'Finished' : 'Stopped';
    stateChip.dataset.state = r?.state ?? '';
    if (!running()) {
      const start = h('button', { type: 'button', class: 'primary', disabled: !!problems.length, onclick: () => void startRun() }, r && r.state !== 'ready' ? 'Run again' : 'Start program') as HTMLButtonElement;
      runEl.replaceChildren(
        start,
        problems.length ? h('span', { class: 'bad' }, `Not ready: ${problems.map((p) => `${roleName(p.role)}: ${p.problems[0]}`).join(' · ')}`) : h('span', { class: 'hint' }, `${prog.steps.length} step${prog.steps.length === 1 ? '' : 's'}. You can Hold or Stop it at any time; the cards above stay usable.`),
        r?.state === 'finished' ? h('span', { class: 'good' }, ' · Last run finished') : r?.state === 'stopped' ? h('span', { class: 'warn' }, ' · Last run stopped') : '',
      );
      return;
    }
    const step = r!.step;
    statusClock = h('span', {}, clockText());
    const status = h('div', { class: 'prog-status' },
      h('strong', {}, `Step ${r!.stepIndex + 1} of ${prog.steps.length}${step?.name ? ` · ${step.name}` : ''}`),
      statusClock,
      r!.state === 'held' ? h('div', { class: 'warn' }, `Held: ${r!.holdReason ?? ''}`) : false,
    );
    const prompt = r!.prompt;
    // Built once per step: rebuilding it every second would wipe what the person is typing.
    if (!prompt) promptCache = undefined;
    else if (promptCache?.step !== r!.stepIndex) {
      const ins = (prompt.record ?? []).map((k) => ({ k, i: h('input', { type: 'text', 'aria-label': k }) as HTMLInputElement }));
      const promptEl = h('div', { class: 'prog-prompt', role: 'alert' },
        h('strong', {}, prompt.person),
        ...ins.map(({ k, i }) => h('label', { class: 'inline' }, k, i)),
        h('button', { type: 'button', class: 'primary', onclick: () => void r!.confirm(Object.fromEntries(ins.map(({ k, i }) => [k, i.value]))).then(render) }, 'Done, go on'),
      );
      promptCache = { step: r!.stepIndex, el: promptEl };
    }
    const promptShown = promptCache?.el ?? '';
    runEl.replaceChildren(
      status,
      promptShown,
      h('div', { class: 'prog-row-tools' },
        r!.state === 'held'
          ? h('button', { type: 'button', class: 'primary go', onclick: () => void r!.resume().then(render) }, 'Resume')
          : h('button', { type: 'button', class: 'primary hold', onclick: () => void r!.hold().then(render) }, 'Hold'),
        h('button', { type: 'button', onclick: () => confirm(`Skip step ${r!.stepIndex + 1} and go on to the next?`) && void r!.skip().then(render) }, 'Skip step'),
        h('button', { type: 'button', class: 'danger', onclick: () => confirm('Stop the program? Pumps in it are switched off (its onAbort); heating and stirring stay as they are.') && void r!.stop().then(render) }, 'Stop program'),
      ),
    );
  }

  async function startRun() {
    const rows = checkSetup(app, prog, binding);
    const warn = rows.flatMap((r) => r.warnings.map((w) => `${r.role}: ${w}`));
    if (warn.length && !confirm(`Start anyway?\n\n${warn.join('\n')}`)) return;
    if (!confirm(`Start "${prog.name}"? It changes the units as the steps say. Stop all stops it too.`)) return;
    runner = new ProgramRunner(app, structuredClone(prog), { ...binding });
    runner.changed.on(() => renderLight());
    try {
      await runner.start();
    } catch (e) {
      toast((e as Error).message, 'error');
      runner = undefined;
    }
    clearInterval(timer);
    timer = window.setInterval(() => {
      if (!running()) {
        clearInterval(timer);
        render();
        return;
      }
      void runner!.tick(1);
    }, 1000);
    render();
  }

  // Every second while running only the clock text changes (buttons stay put, so a press is never lost);
  // a full redraw when the step or state changes.
  let lastKey = '';
  function renderLight() {
    const key = `${runner?.state}/${runner?.stepIndex}/${!!runner?.prompt}/${runner?.holdReason ?? ''}`;
    if (key !== lastKey) {
      lastKey = key;
      render();
    } else if (statusClock && running()) statusClock.textContent = clockText();
  }

  app.stoppedAll.on(() => void runner?.stop('stopped by Stop all', true).then(render));
  // Units joining or leaving change which roles can be filled.
  let lastUnits = '';
  app.changed.on(() => {
    const u = app.devices.map((d) => `${d.id}:${d.connected}`).join('|') + `#${!!app.previous}`;
    if (u === lastUnits || running()) return;
    lastUnits = u;
    binding = suggestBinding(app, prog, binding);
    render();
  });

  render();
  return { el, get runner() { return runner; } };
}

export { FORMAT };
