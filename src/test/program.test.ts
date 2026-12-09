import { describe, expect, it } from 'vitest';
import { App } from '../core/app';
import { memoryRunStore } from '../core/runStore';
import { denormalize, normalizeDo, parseDuration, parseProgram, parseRate, parseVolume, type Program } from '../core/program';
import { ProgramRunner, checkSetup, suggestBinding } from '../core/programRunner';
import { recordingToProgram } from '../core/recordingToProgram';
import { getDriver } from '../modules';
import { retControlVisc } from '../modules/ret-control-visc/module';
import { eurostar60 } from '../modules/eurostar-60-control/module';
import { sp30 } from '../modules/aiiboom-sp30/module';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Run the program's clock: `seconds` of program time, 10× faster than real time. */
async function runFor(r: ProgramRunner, seconds: number, until?: () => boolean) {
  for (let i = 0; i < seconds && !(until?.()); i++) {
    await r.tick(1);
    await wait(100);
  }
}

describe('program format', () => {
  it('reads durations, volumes and rates with units', () => {
    expect(parseDuration('90 s')).toBe(90);
    expect(parseDuration('5 min')).toBe(300);
    expect(parseDuration('1.5 h')).toBe(5400);
    expect(parseVolume('250 µL')).toBe(0.25);
    expect(parseVolume('10 mL')).toBe(10);
    expect(parseRate('30 mL/h')).toBe(0.5);
    expect(parseRate('0.5 mL/min')).toBe(0.5);
    expect(() => parseDuration('soon')).toThrow(/not a duration/);
  });

  it('the design example still reads, and shorthands mean the function\'s main setpoint and switch', async () => {
    const fs = await import('node:fs');
    const p = parseProgram(fs.readFileSync('examples/methods/dropwise-addition.reactor.json', 'utf8'));
    expect(p.steps).toHaveLength(6);
    expect(normalizeDo({ set: 60 }, retControlVisc, 'heating')).toEqual({ set: { temp: 60 }, ramp: {}, from: undefined, on: 'heater' });
    expect(normalizeDo('off', retControlVisc, 'stirring')).toMatchObject({ off: 'stirrer' });
    expect(normalizeDo({ dose: '1.2 mL', rate: '6 mL/min' }, sp30, 'dose')!.dose).toEqual({ ml: 1.2, rate: 6 });
    expect(() => normalizeDo({ dose: '1 mL', rate: '1 mL/min' }, retControlVisc, 'heating')).toThrow(/cannot dose/);
    // and back to the shortest form
    expect(denormalize({ set: { temp: 60 }, ramp: {}, on: 'heater' }, retControlVisc, 'heating')).toEqual({ set: 60 });
    expect(denormalize({ set: { purgeMl: 0.75 }, ramp: {}, on: 'purge' }, sp30, 'dose')).toEqual({ set: { purgeMl: 0.75 }, on: 'purge' });
    expect(() => parseProgram('{"name":"x","equipment":{},"steps":[{"do":{"pump":"off"}}]}')).toThrow(/role "pump" is not in the equipment/);
  });
});

describe('setup check and roles', () => {
  it('fills roles from the page by function kind, and refuses values out of range', async () => {
    const app = new App(memoryRunStore());
    const ret = await app.addDevice({ model: 'retControlVisc', label: 'Hotplate', transport: retControlVisc.simulate() });
    const st = await app.addDevice({ model: 'eurostar60', label: 'Stirrer', transport: eurostar60.simulate() });
    const prog: Program = {
      format: 'reactor-method/0.2', name: 't',
      equipment: { heater: { kind: 'hotplate' }, stirrer: { kind: 'overhead-stirrer' }, reagent: { kind: 'syringe-pump' } },
      steps: [{ do: { heater: { set: 60 }, stirrer: { set: 5000 } }, goOnWhen: { time: '1 s' } }],
    };
    const b = suggestBinding(app, prog);
    expect(b.heater).toEqual({ deviceId: ret.id, fn: 'heating' });
    expect(b.stirrer).toEqual({ deviceId: st.id, fn: 'stirring' });
    expect(b.reagent).toBeUndefined();
    const rows = checkSetup(app, prog, b);
    expect(rows.find((r) => r.role === 'stirrer')!.problems.join()).toMatch(/Step 1:.*2000|range|max/i);
    expect(rows.find((r) => r.role === 'reagent')!.problems.join()).toMatch(/No syringe-pump on the page/);
    expect(rows.find((r) => r.role === 'heater')!.problems).toEqual([]);
    await ret.disconnect(false);
    await st.disconnect(false);
  });
});

describe('running a program', () => {
  it('sets, ramps, waits for time and for a person, holds and resumes, and records every change as "program"', { timeout: 30_000 }, async () => {
    const app = new App(memoryRunStore());
    const st = await app.addDevice({ model: 'eurostar60', label: 'Stirrer', transport: eurostar60.simulate() });
    await wait(300);
    const prog: Program = {
      format: 'reactor-method/0.2', name: 'Stir test',
      equipment: { stirrer: { kind: 'overhead-stirrer' } },
      steps: [
        { name: 'Start', do: { stirrer: { set: 200 } }, goOnWhen: { time: '5 s' } },
        { name: 'Ramp', do: { stirrer: { ramp: { speed: 400 } } }, goOnWhen: { time: '20 s' } },
        { name: 'Add solid', goOnWhen: { person: 'Add 5 g', record: ['mass added (g)'] } },
        { name: 'Stop', do: { stirrer: 'off' }, goOnWhen: { time: '1 s' } },
      ],
    };
    const r = new ProgramRunner(app, prog, suggestBinding(app, prog));
    await r.start();
    expect(st.snapshot.switches.motor).toBe(true);
    expect(st.intended.speed).toBe(200);
    await runFor(r, 6);
    expect(r.stepIndex).toBe(1);
    await runFor(r, 10);
    const mid = st.intended.speed!;
    expect(mid).toBeGreaterThan(200);
    expect(mid).toBeLessThan(400);
    // Hold freezes the step clock; the ramp does not move.
    await r.hold();
    await runFor(r, 8);
    expect(st.intended.speed).toBe(mid);
    expect(r.stepIndex).toBe(1);
    await r.resume();
    await runFor(r, 15, () => r.stepIndex === 2);
    expect(st.intended.speed).toBe(400);
    expect(r.prompt?.person).toBe('Add 5 g');
    await runFor(r, 5);
    expect(r.stepIndex).toBe(2); // waits for the person
    await r.confirm({ 'mass added (g)': '5.03' });
    await runFor(r, 3, () => r.state === 'finished');
    expect(r.state).toBe('finished');
    expect(st.snapshot.switches.motor).toBe(false);
    const prog_ = app.run!.changes.filter((c) => c.source === 'program');
    expect(prog_.length).toBeGreaterThan(4);
    expect(app.run!.notes.some((n) => /"Add 5 g" confirmed: mass added \(g\) = 5\.03/.test(n.text))).toBe(true);
    await st.disconnect(false);
  });

  it('a syringe-pump dose waits until it is in; a hold pauses the pump and Resume finishes it', { timeout: 40_000 }, async () => {
    const app = new App(memoryRunStore());
    const sp = await app.addDevice({ model: 'aiiboomSp30', label: 'Syringe', transport: sp30.simulate() });
    sp.setSafetySetting('syringeMl', 0.5);
    sp.setSafetySetting('rateMax', 60);
    await sp.setSwitch('drive', true);
    for (let i = 0; i < 40 && sp.snapshot.values.busy !== 0; i++) await wait(100);
    await wait(1500);
    const prog: Program = {
      format: 'reactor-method/0.2', name: 'Dose test',
      equipment: { reagent: { kind: 'syringe-pump' } },
      steps: [
        { name: 'Rates', do: { reagent: { set: { fillRate: 30 } } }, goOnWhen: { time: '1 s' } },
        { name: 'Dose', do: { reagent: { dose: '0.6 mL', rate: '15 mL/min' } }, goOnWhen: 'done' },
      ],
    };
    const r = new ProgramRunner(app, prog, suggestBinding(app, prog));
    await r.start();
    await runFor(r, 3, () => r.stepIndex === 1);
    expect(sp.snapshot.switches.dose).toBe(true);
    await wait(1500);
    await r.hold();
    expect(sp.snapshot.values.paused).toBe(1);
    await wait(1500);
    await r.resume();
    expect(sp.snapshot.values.paused).toBe(0);
    for (let i = 0; i < 150 && r.state !== 'finished'; i++) {
      await r.tick(1);
      await wait(100);
    }
    expect(r.state).toBe('finished');
    expect(sp.snapshot.values.doseDone).toBeCloseTo(0.6, 1);
    await sp.disconnect(false);
  });
});

describe('recording → program → run again', () => {
  it('turns what a person did into steps, and running them repeats it', { timeout: 40_000 }, async () => {
    const app = new App(memoryRunStore());
    const st = await app.addDevice({ model: 'eurostar60', label: 'Stirrer', transport: eurostar60.simulate() });
    await wait(300);
    app.note('Start stirring');
    await st.setSetpoint('speed', 250);
    await st.setSwitch('motor', true);
    await wait(4500);
    await st.setSetpoint('speed', 450);
    await wait(4500);
    await st.setSwitch('motor', false);
    const prog = recordingToProgram(app.run!, (id) => getDriver(app.devices.find((d) => d.id === id)!.driver.model));
    expect(Object.values(prog.equipment)).toEqual([{ kind: 'overhead-stirrer', label: 'Stirrer › Stirring', prefer: ['eurostar60'] }]);
    const role = Object.keys(prog.equipment)[0];
    expect(prog.steps.map((s) => s.do?.[role])).toEqual([{ set: 250 }, { set: { speed: 450 } }, 'off']);
    expect(prog.steps[0].name).toBe('Start stirring');
    expect(prog.steps[0].goOnWhen).toEqual({ time: '5 s' });
    expect(prog.steps[1].goOnWhen).toEqual({ time: '5 s' });
    // It is a valid file, and it runs.
    const again = parseProgram(JSON.stringify(prog));
    const r = new ProgramRunner(app, again, suggestBinding(app, again));
    await r.start();
    expect(st.intended.speed).toBe(250);
    await runFor(r, 20, () => r.state === 'finished');
    expect(r.state).toBe('finished');
    expect(st.intended.speed).toBe(450);
    expect(st.snapshot.switches.motor).toBe(false);
    await st.disconnect(false);
  });

  it('a syringe dose that ended by itself becomes a step that waits for "done"; values kept by the app join it', { timeout: 40_000 }, async () => {
    const app = new App(memoryRunStore());
    const sp = await app.addDevice({ model: 'aiiboomSp30', label: 'Syringe', transport: sp30.simulate() });
    sp.setSafetySetting('syringeMl', 0.5);
    sp.setSafetySetting('rateMax', 60);
    await sp.setSwitch('drive', true);
    for (let i = 0; i < 40 && sp.snapshot.values.busy !== 0; i++) await wait(100);
    await wait(1500);
    await sp.setSetpoint('dose', 0.3);
    await wait(4000); // typing the rates takes a while: these do nothing until the dose starts
    await sp.setSetpoint('doseRate', 30);
    await sp.setSetpoint('fillRate', 30);
    await wait(4000);
    await sp.setSwitch('dose', true);
    for (let i = 0; i < 100 && sp.snapshot.switches.dose; i++) await wait(100);
    await wait(8000);
    await sp.runAction('empty');
    const prog = recordingToProgram(app.run!, (id) => getDriver(app.devices.find((d) => d.id === id)!.driver.model));
    const role = Object.keys(prog.equipment)[0];
    expect(prog.equipment[role].kind).toBe('syringe-pump');
    const doseStep = prog.steps.find((s) => JSON.stringify(s.do?.[role]).includes('"dose"'))!;
    expect(doseStep.do![role]).toEqual({ set: { dose: 0.3, doseRate: 30, fillRate: 30 }, on: true });
    expect(prog.steps[0].do![role]).toEqual({ on: 'drive' }); // initialize
    expect(doseStep.goOnWhen).toBe('done');
    const i = prog.steps.indexOf(doseStep);
    expect(prog.steps[i + 1]).toMatchObject({ name: 'Wait' });
    expect(prog.steps.at(-1)!.do![role]).toEqual({ press: 'empty' });
    await sp.disconnect(false);
  });
});

// A stand-in unit: what the runner uses of a DeviceInstance, with hooks to make things happen at a set moment.
import { Emitter } from '../core/emitter';
import type { ChangeRecord } from '../core/types';
function fakeDev(id: string, label: string) {
  const d = {
    id, label, driver: eurostar60, connected: true,
    snapshot: { values: {} as Record<string, number>, setpoints: {} as Record<string, number>, switches: {} as Record<string, boolean> },
    intended: {} as Record<string, number>,
    tripped$: new Emitter<string>(), acted: new Emitter<ChangeRecord>(),
    onSet: undefined as undefined | ((k: string, v: number) => void),
    groupLabel: (k?: string) => k,
    checkSetpoint: (_k: string, v: number) => v,
    async setSetpoint(k: string, v: number) { d.snapshot.setpoints[k] = v; d.intended[k] = v; d.onSet?.(k, v); },
    async setSwitch(k: string, on: boolean) { d.snapshot.switches[k] = on; },
    async runAction(_k: string) {},
  };
  return d;
}

describe('runner edge cases (bug review 2026-12-09)', () => {
  const prog: Program = {
    format: 'reactor-method/0.2', name: 'Two stirrers',
    equipment: { a: { kind: 'overhead-stirrer' }, b: { kind: 'overhead-stirrer' } },
    steps: [{ do: { a: { set: 200 }, b: { set: 300 } }, goOnWhen: { time: '10 s' } }, { do: { a: 'off', b: 'off' }, goOnWhen: { time: '1 s' } }],
  };

  it('a safety stop while a step is being set up stops the rest of the step; Resume finishes it', async () => {
    const a = fakeDev('A', 'Stirrer A');
    const b = fakeDev('B', 'Stirrer B');
    a.onSet = () => a.tripped$.emit('torque too high'); // the stop comes while role a is being set
    const host = { devices: [a, b] as never[], note: () => {} };
    const r = new ProgramRunner(host, prog, { a: { deviceId: 'A', fn: 'stirring' }, b: { deviceId: 'B', fn: 'stirring' } });
    await r.start();
    await new Promise((res) => setTimeout(res, 0));
    expect(r.state).toBe('held');
    expect(b.intended.speed).toBeUndefined(); // b was not started after the safety stop
    a.onSet = undefined;
    await r.resume();
    expect(b.intended.speed).toBe(300);
    expect(b.snapshot.switches.motor).toBe(true);
  });

  it('holds when a unit in the run is removed from the page', async () => {
    const a = fakeDev('A', 'Stirrer A');
    const b = fakeDev('B', 'Stirrer B');
    const host = { devices: [a, b] as never[], note: () => {} };
    const r = new ProgramRunner(host, prog, { a: { deviceId: 'A', fn: 'stirring' }, b: { deviceId: 'B', fn: 'stirring' } });
    await r.start();
    host.devices = [a] as never[];
    await r.tick(1);
    expect(r.state).toBe('held');
    expect(r.holdReason).toMatch(/removed from the page/);
  });

  it('Skip ends a job the hold paused, so it does not stay paused', async () => {
    const pump = { ...fakeDev('P', 'Syringe'), driver: sp30 };
    const ran: string[] = [];
    pump.runAction = async (k: string) => {
      ran.push(k);
      if (k === 'pause_dose') pump.snapshot.values.paused = 1;
    };
    const p: Program = {
      format: 'reactor-method/0.2', name: 'Dose', equipment: { r: { kind: 'syringe-pump' } },
      steps: [{ do: { r: { dose: '1 mL', rate: '1 mL/min' } }, goOnWhen: 'done' }, { goOnWhen: { time: '1 s' } }],
    };
    const r = new ProgramRunner({ devices: [pump] as never[], note: () => {} }, p, { r: { deviceId: 'P', fn: 'dose' } });
    await r.start();
    expect(pump.snapshot.switches.dose).toBe(true);
    await r.hold();
    expect(ran).toEqual(['pause_dose']);
    await r.skip();
    expect(pump.snapshot.switches.dose).toBe(false);
    expect(r.stepIndex).toBe(1);
  });
});
