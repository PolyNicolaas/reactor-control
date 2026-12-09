import { describe, expect, it } from 'vitest';
import { DeviceInstance } from '../../core/device';
import { peer, runSafety, snap } from '../shared/testing';
import { rateToV, sp30, toInc, vToRate } from './module';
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
  return { dev, sim, slave: sim.slave, sent };
};

describe('unit conversions (5 mL syringe, N0: 3000 increments per stroke)', () => {
  it('mL ↔ increments and mL/min ↔ increments per second', () => {
    expect(toInc(2.5, 5)).toBe(1500);
    expect(rateToV(1, 5)).toBe(10);          // 1 mL/min = 10 inc/s
    expect(vToRate(1400, 5)).toBeCloseTo(140); // the pump's default speed after initializing
  });
});

describe('SP30 driver against the simulator (real OEM frames)', () => {
  it('connects without moving anything, and shows the pump is not initialized', async () => {
    const { dev, sent, slave } = await connect();
    expect(sent).toEqual([]);
    await until(() => dev.snapshot.values.error !== undefined);
    expect(dev.snapshot.values.error).toBe(7);
    expect(await until(() => dev.ruleStatus.pumpError?.state === 'near')).toBe(true);
    expect(slave.initialized).toBe(false);
    await dev.disconnect(false);
  });

  it('Drive on initializes in N0 with the waste port as output, and the syringe is emptied there', async () => {
    const { dev, slave, sent } = await connect();
    slave.initialized = true;
    slave.pos = 1200;
    await dev.setSwitch('drive', true);
    expect(sent).toEqual(['N0Z0,0,6R']);
    expect(await until(() => slave.initialized && !slave.busy)).toBe(true);
    expect(slave.port).toBe(6);
    expect(slave.pushedOut).toContainEqual([6, 1200]);
    await dev.disconnect(false);
  });

  it('refuses a move before a rate is set, then aspirates and dispenses by volume at that rate', { timeout: 15000 }, async () => {
    const { dev, slave, sent } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    await expect(dev.setSetpoint('volume', 1)).rejects.toThrow(/Set a Rate first/);
    await dev.setSetpoint('rate', 600); // 6000 inc/s: fast, so the test is quick
    await dev.setSetpoint('port', 2);
    await until(() => !slave.busy);
    await dev.setSetpoint('volume', 2.5);
    expect(sent.slice(-1)[0]).toBe('V6000A1500R');
    expect(await until(() => Math.abs((dev.snapshot.values.volume ?? 0) - 2.5) < 1e-9)).toBe(true);
    // The target cannot be read back from the pump: the card shows what was applied, in mL with decimals.
    expect(dev.tracking('volume').text).toBe('Set 2.500 mL · actual 2.500 mL ✓');
    expect(dev.snapshot.setpoints.rate).toBeCloseTo(600);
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

  it('a move sent while the pump is still moving is refused with the pump\'s reason', async () => {
    const { dev, slave } = await connect();
    await dev.setSwitch('drive', true);
    await until(() => slave.initialized && !slave.busy);
    await dev.setSetpoint('rate', 6); // 60 inc/s: slow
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
    await dev.setSetpoint('rate', 600);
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
    await dev.setSetpoint('rate', 60); // limit is 5 mL/min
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
  const s = (v: Record<string, number | undefined>, sp: Record<string, number | undefined> = { rate: 1 }, drive = true) =>
    snap({ ...base, ...v }, sp, { drive });

  it('Ports and syringe: trips when the waste port is the flask port, or does not exist', () => {
    expect(runSafety(sp30Safety, () => s({}), 5, { set: { wastePort: 1, flaskPort: 1 } }).rule).toBe('setup');
    expect(runSafety(sp30Safety, () => s({}), 5, { set: { wastePort: 8 } }).rule).toBe('setup');
    expect(runSafety(sp30Safety, () => s({}), 5).rule).toBeUndefined();
  });

  it('Pump error: trips once on a plunger overload, then waits for an initialization', () => {
    const hit = runSafety(sp30Safety, (t) => s({ error: t < 4 ? 0 : 9, busy: t < 4 ? 1 : 0 }), 10);
    expect(hit.rule).toBe('pumpError');
    expect(hit.t).toBe(4);
    // Not initialized is a warning, not a trip; no error is fine.
    const idle = runSafety(sp30Safety, () => s({ error: 7 }), 10);
    expect(idle.rule).toBeUndefined();
    expect(idle.statuses.pumpError.state).toBe('near');
  });

  it('Status reading: stops the drive when the status stays missing', () => {
    expect(runSafety(sp30Safety, (t) => s({ status: t < 3 ? 96 : undefined, busy: undefined, error: undefined }), 30).rule).toBe('statusReading');
    expect(runSafety(sp30Safety, () => s({}), 30).rule).toBeUndefined();
    // Drive off: nothing to stop.
    expect(runSafety(sp30Safety, () => s({ status: undefined, error: undefined }, {}, false), 30).rule).toBeUndefined();
  });

  it('Max rate into flask: trips on a fast push into the flask, not on a fast refill or a push to waste', () => {
    const into = runSafety(sp30Safety, (t) => s({ busy: 1, running: t < 3 ? 0 : 1, flow: t < 3 ? 0 : 20 }, { rate: 20 }), 10);
    expect(into.rule).toBe('rate');
    expect(into.t).toBe(3);
    // Same speed, but drawing in or pushing to another port: running stays 0.
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 0, flow: -20 }, { rate: 20 }), 10).rule).toBeUndefined();
    // Measured flow alone (speed changed from the bench terminal, read-back missing) also trips.
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 9 }, {}), 10).rule).toBe('rate');
    expect(runSafety(sp30Safety, () => s({ busy: 1, running: 1, flow: 4 }, { rate: 4 }), 10).rule).toBeUndefined();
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
