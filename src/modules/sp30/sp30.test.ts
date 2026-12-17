import { describe, expect, it } from 'vitest';
import { DeviceInstance } from '../../core/device';
import { peer, runSafety, snap } from '../shared/testing';
import { MAX_LOOPS, planTransfer, rateToV, resumeCommand, sp30, toInc, vToRate } from './module';
import { sp30Safety } from './safety';
import { Sp30Sim } from './sim';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 4000) => {
  const start = Date.now();
  while (!ok() && Date.now() < start + ms) await wait(20);
  if (process.env.DEBUG_UNTIL) console.log('until', Date.now() - start, ok());
  return ok();
};

const connect = async () => {
  const sim = new Sp30Sim();
  const dev = new DeviceInstance('sp', sp30, 'Syringe', '#000', sim.transport, 100);
  const sent: string[] = [];
  dev.events.on((e) => e.kind === 'tx' && !dev.isPollCommand(e.text) && sent.push(e.text));
  await dev.connect();
  dev.setSafetySetting('syringeMl', 5);
  return { dev, sim, slave: sim.slave, sent };
};

describe('unit conversions (5 mL syringe, N0: 3000 increments per stroke, and V counts the same increments, D71)', () => {
  it('mL ↔ increments and mL/min ↔ V per second', () => {
    expect(toInc(2.5, 5)).toBe(1500);
    expect(rateToV(1, 5)).toBe(10);          // 1 mL/min = 10 inc/s
    expect(vToRate(1400, 5)).toBeCloseTo(140); // the pump's default speed after initializing
  });
});

describe('dose and purge command strings (loops g…G, p. 29)', () => {
  const base = { syringeMl: 0.5, fillRate: 30, pushRate: 5, fromPort: 2, toPort: 1 };
  it('one part stroke: no loop', () => {
    const p = planTransfer({ ...base, volumeMl: 0.25 });
    expect(p.cmd).toBe('B2V3000A1500M200B1V500A0M200R');
    expect(p).toMatchObject({ full: 0, rest: 1500, ml: 0.25 });
  });
  it('exactly one full stroke: no loop either', () => {
    expect(planTransfer({ ...base, volumeMl: 0.5 }).cmd).toBe('B2V3000A3000M200B1V500A0M200R');
  });
  it('2.1 mL with a 0.5 mL syringe: four full strokes in a loop, then 0.1 mL', () => {
    const p = planTransfer({ ...base, volumeMl: 2.1 });
    expect(p.cmd).toBe('gB2V3000A3000M200B1V500A0M200G4B2V3000A600M200B1V500A0M200R');
    expect(p.ml).toBeCloseTo(2.1);
  });
  it('never sends G0 (loop forever), and refuses what the pump cannot do', () => {
    for (const v of [0.001, 0.5, 0.75, 1, 1.5, 10, 500]) expect(planTransfer({ ...base, volumeMl: v }).cmd).not.toMatch(/G0(?!\d)/);
    expect(() => planTransfer({ ...base, volumeMl: 0.00005 })).toThrow(/less than one plunger step/);
    expect(() => planTransfer({ ...base, volumeMl: 1, toPort: 2 })).toThrow(/same port/);
    expect(() => planTransfer({ ...base, volumeMl: 1, pushRate: 100 })).toThrow(/Dose rate: a 0.5 mL syringe runs at 0.05–60 mL\/min/);
    expect(() => planTransfer({ ...base, syringeMl: 0.05, fillRate: 5, pushRate: 1, volumeMl: 0.05 * (MAX_LOOPS + 2) })).toThrow(/loops at most/);
  });
});

describe('resuming a paused job (from the state now)', () => {
  const set = { syringeMl: 0.5, flaskPort: 1, reagentPort: 2, wastePort: 6 };
  const intended = { fillRate: 30, doseRate: 5 };
  const ctx = (values: Record<string, number>, switches = { drive: true, dose: true }) =>
    ({ set, intended, snapshot: { values: { busy: 0, error: 0, ...values }, setpoints: {}, switches } }) as never;
  it('pushes the syringe into the flask, then refills for the rest', () => {
    // 0.2 mL in the syringe (1200), 0.7 mL left: push 0.2, then one full 0.5 mL stroke.
    expect(resumeCommand('dose', ctx({ pos: 1200, doseLeft: 0.7 }))).toBe('B1V500A0M200B2V3000A3000M200B1V500A0M200R');
  });
  it('pushes only what is left when the syringe holds more', () => {
    expect(resumeCommand('dose', ctx({ pos: 2400, doseLeft: 0.1 }))).toBe('B1V500A1800M200R');
  });
  it('an empty syringe starts with fresh strokes; a purge resumes to waste at the fill rate', () => {
    expect(resumeCommand('purge', ctx({ pos: 0, purgeLeft: 0.25 }, { drive: true, purge: true } as never))).toBe('B2V3000A1500M200B6V3000A0M200R');
  });
  it('refuses when nothing is left, while moving, or with an error', () => {
    expect(() => resumeCommand('dose', ctx({ pos: 0, doseLeft: 0 }))).toThrow(/Nothing left/);
    expect(() => resumeCommand('dose', ctx({ pos: 0, doseLeft: 1, busy: 1 }))).toThrow(/still moving/);
    expect(() => resumeCommand('dose', ctx({ pos: 0, doseLeft: 1, error: 9 }))).toThrow(/error 9/);
  });
});

describe('SP30 driver against the simulator (real OEM frames)', () => {
  it('moves nothing until the syringe size is set, because the pump cannot report it', async () => {
    const sim = new Sp30Sim();
    const dev = new DeviceInstance('sp', sp30, 'Syringe', '#000', sim.transport, 100);
    await dev.connect();
    await expect(dev.setSwitch('drive', true)).rejects.toThrow(/Set the syringe size first/);
    await until(() => dev.snapshot.values.pos !== undefined);
    expect(dev.snapshot.values.volume).toBeUndefined();
    expect(await until(() => dev.ruleStatus.setup?.state === 'near')).toBe(true);
    expect(dev.ruleStatus.setup.text).toMatch(/Syringe size not set/);
    dev.setSafetySetting('syringeMl', 0.5);
    await dev.setSwitch('drive', true);
    expect(await until(() => sim.slave.initialized && !sim.slave.busy)).toBe(true);
    await dev.disconnect(false);
  });

  it('purge fills the reagent line and syringe through to waste; then a 1.2 mL dose goes into the flask, refilling, and Dose ends by itself', { timeout: 30000 }, async () => {
    const { dev, slave, sent } = await connect();
    dev.setSafetySetting('syringeMl', 0.5);
    dev.setSafetySetting('rateMax', 60);
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await expect(dev.setSwitch('purge', true)).rejects.toThrow(/Purge volume/);
    await dev.setSetpoint('purgeMl', 0.75);
    await dev.setSetpoint('fillRate', 60); // the fastest a 0.5 mL syringe goes: V6000
    await dev.setSwitch('purge', true);
    expect(sent.slice(-1)[0]).toBe('B2V6000A3000M200B6V6000A0M200B2V6000A1500M200B6V6000A0M200R');
    expect(await until(() => dev.snapshot.switches.purge === false, 10000)).toBe(true);
    const toPort = (p: number) => slave.pushedOut.filter(([q]) => q === p).reduce((a, [, n]) => a + n, 0);
    expect(toPort(6)).toBe(4500); // 0.75 mL to waste
    // The Purge section counts it: Purged 0.75 mL, nothing left.
    await wait(300);
    expect(dev.snapshot.values.purged).toBeCloseTo(0.75, 2);
    expect(dev.snapshot.values.purgeLeft).toBeCloseTo(0, 2);
    expect(toPort(1)).toBe(0);
    expect(dev.snapshot.values.dispensed).toBe(0);
    // Dose 1.2 mL at 30 mL/min: two full strokes in a loop and 0.2 mL.
    await dev.setSetpoint('dose', 1.2);
    await dev.setSetpoint('doseRate', 30);
    await dev.setSwitch('dose', true);
    expect(sent.slice(-1)[0]).toBe('gB2V6000A3000M200B1V3000A0M200G2B2V6000A1200M200B1V3000A0M200R');
    expect(await until(() => dev.snapshot.switches.dose === false, 15000)).toBe(true);
    expect(toPort(1)).toBe(7200); // 1.2 mL into the flask
    await wait(300);
    expect(dev.snapshot.values.doseDone).toBeCloseTo(1.2, 2);
    expect(dev.snapshot.values.doseLeft).toBeCloseTo(0, 2);
    expect(dev.tripped).toEqual({});
    expect(slave.foreverLoops).toBe(0);
    await dev.disconnect(false);
  });

  it('a dose refuses to start with liquid left in the syringe, or while another job runs; switching Dose off stops the pump', { timeout: 15000 }, async () => {
    const { dev, slave } = await connect();
    dev.setSafetySetting('rateMax', 600);
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('fillRate', 600);
    await dev.setSetpoint('volume', 1);
    await until(() => !slave.busy && slave.pos === 600 && dev.snapshot.values.pos === 600 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('dose', 2);
    await dev.setSetpoint('doseRate', 600);
    await expect(dev.setSwitch('dose', true)).rejects.toThrow(/still holds 1.000 mL/);
    await dev.setSetpoint('port', 6);
    await until(() => !slave.busy && dev.snapshot.values.port === 6 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('volume', 0);
    await until(() => !slave.busy && slave.pos === 0 && dev.snapshot.values.pos === 0 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('doseRate', 6);
    await dev.setSwitch('dose', true);
    await expect(dev.setSwitch('purge', true)).rejects.toThrow(/already running/);
    await expect(dev.setSetpoint('port', 3)).rejects.toThrow(/Pause it/);
    await wait(400);
    await dev.setSwitch('dose', false);
    expect(await until(() => !slave.busy)).toBe(true);
    await dev.disconnect(false);
  });

  it('connects without moving anything, and shows the pump is not initialized', async () => {
    const { dev, sent, slave } = await connect();
    expect(sent).toEqual([]);
    await until(() => dev.snapshot.values.error !== undefined);
    expect(dev.snapshot.values.error).toBe(7);
    expect(await until(() => dev.ruleStatus.pumpError?.state === 'near')).toBe(true);
    expect(slave.initialized).toBe(false);
    await dev.disconnect(false);
  });

  it('Drive on initializes (Z, then N0: the pump refuses N first) with the waste port as output, and the syringe is emptied there', async () => {
    const { dev, slave, sent } = await connect();
    slave.initialized = true;
    slave.pos = 1200;
    await dev.setSwitch('drive', true);
    expect(sent).toEqual(['Z0,0,6N0R']);
    expect(await until(() => slave.initialized && !slave.busy)).toBe(true);
    expect(slave.port).toBe(6);
    expect(slave.pushedOut).toContainEqual([6, 1200]);
    await dev.disconnect(false);
  });

  it('refuses a move before a rate is set, then aspirates and dispenses by volume at that rate', { timeout: 15000 }, async () => {
    const { dev, slave, sent } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await expect(dev.setSetpoint('volume', 1)).rejects.toThrow(/Set a Fill rate/);
    await dev.setSetpoint('fillRate', 600); // V6000, the pump's fastest, so the test is quick
    await dev.setSetpoint('doseRate', 600);
    expect(sent.some((c) => /Rate/.test(c))).toBe(false); // rates are kept by the app, not sent alone
    await dev.setSetpoint('port', 2);
    await until(() => !slave.busy);
    await dev.setSetpoint('volume', 2.5);
    expect(sent.slice(-1)[0]).toBe('V6000A1500R');
    expect(await until(() => Math.abs((dev.snapshot.values.volume ?? 0) - 2.5) < 1e-9)).toBe(true);
    // The target cannot be read back from the pump: the card shows what was applied, in mL with decimals.
    expect(dev.tracking('volume').text).toBe('Set 2.500 mL · actual 2.500 mL ✓');
    expect(dev.snapshot.values.pumpRate).toBeCloseTo(600);
    // Nothing went to the flask yet (port 2 is a reservoir here; flask = port 1).
    expect(dev.snapshot.values.dispensed).toBe(0);
    await dev.setSetpoint('port', 1);
    await until(() => !slave.busy && slave.port === 1);
    dev.setSafetySetting('rateMax', 600); // the default 5 mL/min limit would (rightly) stop this fast push
    await dev.setSetpoint('volume', 0.5);
    expect(await until(() => Math.abs((dev.snapshot.values.volume ?? 0) - 0.5) < 1e-9)).toBe(true);
    await wait(250);
    expect(dev.snapshot.values.dispensed).toBeCloseTo(2, 3);
    await dev.disconnect(false);
  });

  it('Empty to waste pushes the syringe out of the waste port; Zero counters sets Dosed and Added to flask to 0', { timeout: 15000 }, async () => {
    const { dev, slave, sent } = await connect();
    dev.setSafetySetting('rateMax', 600);
    await expect(dev.runAction('empty')).rejects.toThrow(/Drive on first/);
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await expect(dev.runAction('empty')).rejects.toThrow(/Set a Fill rate first/);
    await dev.setSetpoint('fillRate', 600);
    await dev.setSetpoint('doseRate', 600);
    await dev.setSetpoint('port', 1); // flask
    await until(() => dev.snapshot.values.port === 1 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('volume', 2);
    await until(() => dev.snapshot.values.pos === 1200 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('volume', 1); // 1 mL into the flask
    await until(() => dev.snapshot.values.pos === 600 && dev.snapshot.values.busy === 0);
    await wait(250);
    expect(dev.snapshot.values.dispensed).toBeCloseTo(1, 2);
    await dev.runAction('empty');
    expect(sent.slice(-1)[0]).toBe('B6M1500V6000A0R');
    expect(await until(() => slave.pos === 0 && slave.port === 6 && dev.snapshot.values.pos === 0, 6000)).toBe(true);
    expect(slave.pushedOut.filter(([p]) => p === 6).reduce((t, [, n]) => t + n, 0)).toBe(600);
    expect(dev.snapshot.values.dispensed).toBeCloseTo(1, 2); // the rest went to waste, not the flask
    await dev.runAction('zero');
    expect(dev.snapshot.values.dispensed).toBe(0);
    await wait(250);
    expect(dev.snapshot.values.dispensed).toBe(0);
    expect(dev.snapshot.values.doseDone).toBe(0);
    await dev.disconnect(false);
  });

  it('Pause stops the dose part way and keeps it open; fixes are allowed; Resume finishes exactly the dose', { timeout: 30000 }, async () => {
    const { dev, slave, sent } = await connect();
    dev.setSafetySetting('syringeMl', 0.5);
    dev.setSafetySetting('rateMax', 60);
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('dose', 1.2);
    await dev.setSetpoint('doseRate', 15);
    await dev.setSetpoint('fillRate', 30);
    const pause = sp30.actions!.find((a) => a.key === 'pause_dose')!;
    const resume = sp30.actions!.find((a) => a.key === 'resume_dose')!;
    expect(pause.shownWhen!(dev.snapshot)).toBe(false); // nothing to pause yet
    await dev.setSwitch('dose', true);
    expect(pause.shownWhen!(dev.snapshot)).toBe(true);
    // Pause while the first stroke is being pushed into the flask.
    expect(await until(() => slave.port === 1 && slave.pos > 0 && slave.pos < 2500, 8000)).toBe(true);
    await dev.runAction('pause_dose');
    expect(sent.slice(-1)[0]).toBe('TR');
    await wait(1500); // longer than a job end check: a paused dose must not end by itself
    expect(dev.snapshot.switches.dose).toBe(true);
    expect(dev.snapshot.values.paused).toBe(1);
    expect(dev.status).toBe('Paused');
    expect(resume.shownWhen!(dev.snapshot)).toBe(true);
    expect(pause.shownWhen!(dev.snapshot)).toBe(false);
    // While paused, a fix is allowed (turn the valve and back), a new job is not.
    await dev.setSetpoint('port', 3);
    await until(() => slave.port === 3 && dev.snapshot.values.busy === 0);
    await expect(dev.setSwitch('purge', true)).rejects.toThrow(/paused/);
    const inSyringe = slave.pos;
    expect(inSyringe).toBeGreaterThan(0);
    // Resume: the syringe's contents go into the flask first (valve back to 1), then fresh strokes.
    await dev.runAction('resume_dose');
    expect(sent.slice(-1)[0]).toMatch(/^B1V1500A0M200/);
    expect(await until(() => dev.snapshot.switches.dose === false, 15000)).toBe(true);
    const toFlask = slave.pushedOut.filter(([q]) => q === 1).reduce((a, [, n]) => a + n, 0);
    // 1.2 mL = 7200 increments; Added to flask errs high, so a resumed dose may come out a little short, never over.
    expect(toFlask).toBeLessThanOrEqual(7200);
    expect(toFlask).toBeGreaterThan(7200 - 300);
    expect(dev.snapshot.values.paused).toBe(0);
    expect(slave.foreverLoops).toBe(0);
    await dev.disconnect(false);
  });

  it('Start over: stops, ends the job, zeroes the counters and initializes again (refused while a safety stop locks the drive)', { timeout: 15000 }, async () => {
    const { dev, slave, sent } = await connect();
    dev.setSafetySetting('rateMax', 600);
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('fillRate', 600);
    await dev.setSetpoint('doseRate', 600);
    await dev.setSetpoint('port', 1);
    await until(() => dev.snapshot.values.port === 1 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('volume', 2);
    await until(() => dev.snapshot.values.pos === 1200 && dev.snapshot.values.busy === 0);
    await dev.setSetpoint('volume', 1);
    await until(() => dev.snapshot.values.pos === 600 && dev.snapshot.values.busy === 0);
    await wait(250);
    expect(dev.snapshot.values.dispensed).toBeCloseTo(1, 2);
    await dev.runAction('startOver');
    expect(sent.slice(-2)).toEqual(['TR', 'Z0,0,6N0R']);
    expect(dev.snapshot.values.dispensed).toBe(0);
    expect(dev.snapshot.switches.drive).toBe(true);
    expect(await until(() => slave.initialized && !slave.busy && slave.pos === 0 && slave.port === 6)).toBe(true);
    await wait(300);
    expect(dev.snapshot.values.dispensed).toBe(0); // the initialization went to waste, not the flask
    // A safety stop that locks out the drive also blocks Start over (it would move the pump).
    dev.tripped.pumpError = 'test';
    await expect(dev.runAction('startOver')).rejects.toThrow(/locked out by a safety stop/);
    await dev.disconnect(false);
  });

  it('Speed check: about ×1 when the plunger moves at the rate set, about ×4 when the speed scale is 4× off', { timeout: 15000 }, async () => {
    for (const [factor, rate] of [[1, 60], [4, 30]] as const) {
      const { dev, slave } = await connect();
      slave.speedFactor = factor;
      await dev.setSwitch('drive', true);
      await until(() => slave.initialized && !slave.busy && dev.snapshot.values.busy === 0);
      await dev.setSetpoint('fillRate', rate);
      await dev.setSetpoint('volume', 2);
      expect(await until(() => !slave.busy && dev.snapshot.values.busy === 0, 6000)).toBe(true);
      expect(dev.snapshot.values.speedRatio).toBeGreaterThan(factor * 0.8);
      expect(dev.snapshot.values.speedRatio).toBeLessThan(factor * 1.25);
      await dev.disconnect(false);
    }
  });

  it('a move sent while the pump is still moving is refused with the pump\'s reason', async () => {
    const { dev, slave } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    await dev.setSetpoint('fillRate', 6); // V60: 60 increments/s: slow
    await dev.setSetpoint('volume', 5);
    await wait(3500); // past the 3 s grace: a slow move is "rising", not "stuck"
    expect(dev.tracking('volume').text).toMatch(/^Set 5\.000 mL · actual 0\.\d{3} mL, rising…$/);
    await expect(dev.setSetpoint('port', 3)).rejects.toThrow(/busy/);
    await dev.stopAll();
    expect(slave.busy).toBe(false);
    await dev.disconnect(false);
  });

  it('a jammed line (plunger overload) becomes a safety stop on the card', async () => {
    const { dev, slave } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    await dev.setSetpoint('fillRate', 600);
    slave.jam();
    await dev.setSetpoint('volume', 4);
    expect(await until(() => !!dev.tripped.pumpError)).toBe(true);
    expect(await until(() => dev.snapshot.switches.drive === false)).toBe(true);
    expect(slave.error).toBe(9);
    await dev.disconnect(false);
  });

  it('pushing into the flask faster than the limit stops the drive; the same speed to a reservoir does not', { timeout: 15000 }, async () => {
    const { dev, slave } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    await dev.setSetpoint('fillRate', 600);
    await dev.setSetpoint('doseRate', 600); // limit is 5 mL/min
    await dev.setSetpoint('port', 2);
    await until(() => !slave.busy && slave.port === 2);
    await dev.setSetpoint('volume', 2);
    await until(() => !slave.busy);
    await wait(300);
    expect(dev.tripped.rate).toBeUndefined();
    await dev.setSetpoint('port', 1);
    await until(() => !slave.busy && slave.port === 1);
    await dev.setSetpoint('volume', 0);
    expect(await until(() => !!dev.tripped.rate)).toBe(true);
    expect(await until(() => !slave.busy && dev.snapshot.switches.drive === false)).toBe(true); // terminated part way
    expect(slave.pos).toBeGreaterThan(0);
    await dev.disconnect(false);
  });

  it('a pump that was power-cycled (not initialized any more) turns the drive off on the card', async () => {
    const { dev, slave } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    slave.initialized = false;
    expect(await until(() => dev.snapshot.switches.drive === false)).toBe(true);
    await dev.disconnect(false);
  });
});

describe('SP30 safety', () => {
  const base = { status: 96, busy: 0, error: 0, flow: 0, running: 0, dispensed: 0 };
  const s = (v: Record<string, number | undefined>, sp: Record<string, number | undefined> = {}, drive = true) =>
    snap({ ...base, ...v }, sp, { drive });

  it('Ports and syringe: trips when the waste port is the flask port, or does not exist', () => {
    const ml = { syringeMl: 0.5 };
    expect(runSafety(sp30Safety, () => s({}), 5, { set: { ...ml, wastePort: 1, flaskPort: 1 } }).rule).toBe('setup');
    expect(runSafety(sp30Safety, () => s({}), 5, { set: { ...ml, reagentPort: 1, flaskPort: 1 } }).rule).toBe('setup');
    expect(runSafety(sp30Safety, () => s({}), 5, { set: { ...ml, wastePort: 8 } }).rule).toBe('setup');
    expect(runSafety(sp30Safety, () => s({}), 5, { set: ml }).rule).toBeUndefined();
    // Syringe size not set: a warning (nothing can move anyway), not a stop.
    const unset = runSafety(sp30Safety, () => s({}), 5);
    expect(unset.rule).toBeUndefined();
    expect(unset.statuses.setup.state).toBe('near');
  });

  it('Pump error: trips once on a plunger overload, then waits for an initialization', () => {
    const hit = runSafety(sp30Safety, (t) => s({ error: t < 4 ? 0 : 9, busy: t < 4 ? 1 : 0 }), 10);
    expect(hit.rule).toBe('pumpError');
    expect(hit.t).toBe(4);
    // Not initialized is a warning, not a trip; no error is fine.
    const idle = runSafety(sp30Safety, () => s({ error: 7 }), 10);
    expect(idle.rule).toBeUndefined();
    expect(idle.statuses.pumpError.state).toBe('near');
    // A failed valve command (error 8, SP30 p. 32) is a stop too: the valve may be on the wrong port.
    expect(runSafety(sp30Safety, (t) => s({ error: t < 2 ? 0 : 8 }), 10).rule).toBe('pumpError');
  });

  it('Status reading: stops the drive when the status stays missing', () => {
    expect(runSafety(sp30Safety, (t) => s({ status: t < 3 ? 96 : undefined, busy: undefined, error: undefined }), 30).rule).toBe('statusReading');
    expect(runSafety(sp30Safety, () => s({}), 30).rule).toBeUndefined();
    // Drive off: nothing to stop.
    expect(runSafety(sp30Safety, () => s({ status: undefined, error: undefined }, {}, false), 30).rule).toBeUndefined();
  });

  it('Max rate into flask: trips on a fast push into the flask, not on a fast refill or a push to waste', () => {
    const into = runSafety(sp30Safety, (t) => s({ busy: 1, running: t < 3 ? 0 : 1, flow: t < 3 ? 0 : 20, pumpRate: 20 }), 10);
    expect(into.rule).toBe('rate');
    expect(into.t).toBe(3);
    // Same speed, but drawing in or pushing to another port: running stays 0.
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 0, flow: -20, pumpRate: 20 }), 10).rule).toBeUndefined();
    // Measured flow alone (speed changed from the bench terminal, read-back missing) also trips.
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 9 }, {}), 10).rule).toBe('rate');
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 4, pumpRate: 4 }), 10).rule).toBeUndefined();
    // Idle with a dose rate above the limit: a warning on the card, no stop.
    const warn = runSafety(sp30Safety, () => s({}, { doseRate: 20 }), 10);
    expect(warn.rule).toBeUndefined();
    expect(warn.statuses.rate.state).toBe('near');
  });

  it('Volume limit (when on): trips at the total added to the flask', () => {
    const hit = runSafety(sp30Safety, (t) => s({ busy: 1, running: 1, flow: 1, dispensed: t * 0.5 }), 30, { on: ['volume'], set: { volumeMax: 3 } });
    expect(hit.rule).toBe('volume');
    expect(hit.t).toBe(6);
    expect(runSafety(sp30Safety, (t) => s({ dispensed: t * 0.5 }), 30).rule).toBeUndefined(); // off by default
  });

  it('Dose only while stirring: stops the drive while dosing into an unstirred flask', () => {
    const stirrer = (on: boolean) => () => [peer({ provides: ['stirrer'], active: { stirring: on } })];
    const hit = runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 1 }), 30, { peers: stirrer(false) });
    expect(hit.rule).toBe('noStirring');
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 1 }), 30, { peers: stirrer(true) }).rule).toBeUndefined();
    // Refilling from the reservoir with nothing stirring is fine.
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 0, flow: -1 }), 30, { peers: stirrer(false) }).rule).toBeUndefined();
  });
});

describe('SP30 maker-manual details in the simulator', () => {
  it('asks for the plunger position with "?" (p. 21); the pump refuses N before it is initialized', async () => {
    const sim = new Sp30Sim();
    const dev = new DeviceInstance('sp', sp30, 'Syringe', '#000', sim.transport, 100);
    await dev.connect();
    expect(sp30.readings.find((r) => r.key === 'pos')?.cmd).toBe('?');
    expect(await sim.transport.request('N0R')).toBe('S103'); // 0x67: idle, error 7 not initialized
    expect(await sim.transport.request('Z1,0,6N0R')).toBe('S64'); // busy initializing, no error
    await dev.disconnect(false);
  });
});
