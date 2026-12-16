import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceInstance } from '../../core/device';
import { ProgramRunner } from '../../core/programRunner';
import { handyPump } from './module';
import { HandyPumpSim } from './sim';
import { mlPerRevFor, TUBING } from './tubing';

// Doses timed by the app, against the simulator on a fake clock. What went through the pump is measured here from
// the PUMP's registers (running, speed, direction) every 10 ms, independently of the app's own metering.

const K = 0.5; // mL per turn in these tests

async function bench(setup: Record<string, number> = { mlPerRev: K, flaskSide: 1 }) {
  const sim = new HandyPumpSim();
  const dev = new DeviceInstance('hp', handyPump, 'Pump A', '#000', sim.transport);
  const sent: string[] = [];
  const said: string[] = [];
  dev.events.on((e) => e.kind === 'tx' && !dev.isPollCommand(e.text) && sent.push(e.text));
  dev.changes.on((t) => said.push(t));
  const connecting = dev.connect();
  await vi.advanceTimersByTimeAsync(200);
  await connecting;
  for (const [k, v] of Object.entries(setup)) await dev.setSetpoint(k, v);
  const real = { in: 0, out: 0, starts: [] as number[], on: false };
  const t0 = Date.now();
  const meter = setInterval(() => {
    const on = sim.slave.get(1000) === 1;
    if (on && !real.on) real.starts.push((Date.now() - t0) / 1000);
    real.on = on;
    if (on) real[sim.slave.get(1001) === 1 ? 'in' : 'out'] += (sim.slave.get(1002) * K * 0.01) / 60;
  }, 10);
  cleanup.push(() => clearInterval(meter));
  const go = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);
  /** Await something that needs the fake clock to run. */
  const act = async <T>(p: Promise<T>): Promise<T> => {
    const r = p.then((v) => ({ v }), (e: Error) => ({ e }));
    await vi.advanceTimersByTimeAsync(50);
    const x = await r;
    if ('e' in x) throw x.e;
    return x.v;
  };
  const set = async (o: Record<string, number>) => {
    for (const [k, v] of Object.entries(o)) await act(dev.setSetpoint(k, v));
  };
  await go(1.5);
  return { dev, sim, sent, said, real, go, act, set };
}
const cleanup: (() => void)[] = [];
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }));
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
  vi.useRealTimers();
});

describe('tubing', () => {
  it('gives the maker\'s mL per turn for its five sizes, and something in between for others', () => {
    for (const t of TUBING) expect(mlPerRevFor(t.mm)).toBeCloseTo(t.mlPerRev, 4);
    expect(mlPerRevFor(2)).toBeGreaterThan(mlPerRevFor(1.6));
    expect(mlPerRevFor(2)).toBeLessThan(mlPerRevFor(2.4));
    expect(mlPerRevFor(0.5)).toBeGreaterThan(0);
  });

  it('setting the diameter fills in mL per turn and the fastest rate; a calibration can replace it', async () => {
    const b = await bench({});
    await b.set({ tubing: 3.1 });
    expect(b.dev.snapshot.setpoints.mlPerRev).toBeCloseTo(0.6359, 4);
    await b.go(1.5);
    expect(() => b.dev.checkSetpoint('doseRate', 200)).toThrow(/the most the unit can do/);
    await b.set({ mlPerRev: 0.6 });
    expect(b.dev.kept).toEqual({ tubing: 3.1, mlPerRev: 0.6 });
  });
});

describe('one dose', () => {
  it('runs at the speed for the rate, stops at the volume, and switches itself off', async () => {
    const b = await bench();
    await b.set({ dose: 5, doseRate: 30 }); // 60 rpm, 10 s
    await b.act(b.dev.setSwitch('dose', true));
    expect(b.sim.slave.get(1002)).toBeCloseTo(60, 3);
    await b.go(5);
    expect(b.dev.status).toBe('Pumping');
    expect(b.dev.snapshot.values.doseDone!).toBeGreaterThan(1.9);
    expect(b.dev.snapshot.values.doseDone!).toBeLessThan(2.6);
    await b.go(10);
    expect(b.sim.slave.get(1000)).toBe(0);
    expect(b.real.in).toBeGreaterThan(4.95);
    expect(b.real.in).toBeLessThan(5.1);
    expect(b.dev.snapshot.values.doseDone!).toBeCloseTo(b.real.in, 1);
    expect(b.dev.snapshot.values.dispensed!).toBeCloseTo(b.real.in, 1); // the same time is not counted twice
    expect(b.dev.snapshot.switches.dose).toBe(false);
    expect(b.said).toContain('dose finished');
    expect(b.dev.status).toBe('Idle');
    expect(b.dev.tracking('speed').state).not.toBe('mismatch');
  });

  it('refuses, in words and before sending anything, what cannot work', async () => {
    const b = await bench({});
    const refused = (re: RegExp) => expect(b.act(b.dev.setSwitch('dose', true))).rejects.toThrow(re);
    await refused(/Inner diameter/);
    await b.set({ mlPerRev: K });
    await refused(/Set a Dose/);
    await b.set({ dose: 5 });
    await refused(/Set a Rate/);
    await b.set({ doseRate: 30 });
    await refused(/which tube end goes to the flask/);
    await b.set({ flaskSide: 0 }); // clockwise then pulls out of the flask
    await refused(/OUT of the flask/);
    await b.set({ flaskSide: 1, dose: 0.1 });
    await refused(/too short/);
    await b.set({ dose: 5, doses: 3 });
    await refused(/One every/);
    await b.set({ interval: 0.1 }); // 6 s between doses of 10 s
    await refused(/longer than/);
    await b.set({ doses: 1, doseRate: 0.01 });
    await refused(/narrower tubing/);
    expect(b.sent).toEqual([]);
    expect(b.real.in + b.real.out).toBe(0);
  });

  it('Pause stops the pump, Resume gives the rest', async () => {
    const b = await bench();
    await b.set({ dose: 5, doseRate: 30 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(4);
    await b.act(b.dev.runAction('pause'));
    expect(b.sim.slave.get(1000)).toBe(0);
    await b.go(60);
    expect(b.dev.status).toBe('Paused');
    expect(b.real.in).toBeLessThan(2.2);
    await b.act(b.dev.runAction('resume'));
    await b.go(10);
    expect(b.real.in).toBeGreaterThan(4.95);
    expect(b.real.in).toBeLessThan(5.15);
    expect(b.dev.snapshot.switches.dose).toBe(false);
  });

  it('follows a speed turned on the pump\'s knob, and a rate changed on the card', async () => {
    const b = await bench();
    await b.set({ dose: 10, doseRate: 30 }); // 20 s
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(5);
    b.sim.slave.set(1002, 30); // half speed, by hand
    await b.go(5);
    await b.set({ doseRate: 60 });
    expect(b.sim.slave.get(1002)).toBeCloseTo(120, 3);
    await b.go(30);
    expect(b.real.in).toBeGreaterThan(9.6); // the knob is seen at the next poll: at most a second at the old speed
    expect(b.real.in).toBeLessThan(10.3);
  });

  it('a stop on the pump\'s own key pauses the dose instead of counting on', async () => {
    const b = await bench();
    await b.set({ dose: 5, doseRate: 30 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(3);
    b.sim.slave.set(1000, 0);
    await b.go(30);
    expect(b.dev.status).toBe('Paused');
    expect(b.dev.snapshot.values.pauseWhy).toBe(2);
    expect(b.sim.slave.get(1000)).toBe(0);
    await b.act(b.dev.runAction('resume'));
    await b.go(15);
    expect(b.real.in).toBeGreaterThan(4.4); // may fall short by up to a poll, never over
    expect(b.real.in).toBeLessThan(5.1);
  });

  it('a late stop (no replies for a while) is sent as soon as the pump answers, and counted as it happened', async () => {
    const b = await bench();
    b.dev.setSafetySetting('runLostS', 60);
    await b.set({ dose: 5, doseRate: 30 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(8);
    b.sim.slave.fault = 'silent';
    await b.go(10);
    expect(b.sim.slave.get(1000)).toBe(1); // nothing can stop it
    b.sim.slave.fault = undefined;
    await b.go(4);
    expect(b.sim.slave.get(1000)).toBe(0);
    expect(b.dev.snapshot.values.doseDone!).toBeCloseTo(b.real.in, 0);
    expect(b.dev.snapshot.values.doseDone!).toBeGreaterThan(8);
  });
});

describe('several doses at an interval', () => {
  it('gives each dose on time, waits in between, and ends after the last', async () => {
    const b = await bench();
    await b.set({ dose: 2, doseRate: 30, doses: 3, interval: 1 }); // 4 s every minute
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(30);
    expect(b.dev.status).toBe('Waiting');
    expect(b.sim.slave.get(1000)).toBe(0);
    expect(b.dev.snapshot.values.nextIn!).toBeGreaterThan(28);
    expect(b.dev.snapshot.values.nextIn!).toBeLessThan(32);
    expect(b.dev.snapshot.values.doseLeft!).toBeCloseTo(4, 1);
    await b.go(120);
    expect(b.real.starts).toHaveLength(3);
    expect(b.real.starts[1] - b.real.starts[0]).toBeCloseTo(60, 0);
    expect(b.real.starts[2] - b.real.starts[1]).toBeCloseTo(60, 0);
    expect(b.real.in).toBeGreaterThan(5.9);
    expect(b.real.in).toBeLessThan(6.2);
    expect(b.dev.snapshot.switches.dose).toBe(false);
    await b.go(120);
    expect(b.real.starts).toHaveLength(3);
  });

  it('Stop all, and Dose off, end the series for good, also right when the next dose is due', async () => {
    for (const stop of ['all', 'switch'] as const) {
      const b = await bench();
      await b.set({ dose: 2, doseRate: 30, doses: 5, interval: 1 });
      await b.act(b.dev.setSwitch('dose', true));
      await vi.advanceTimersByTimeAsync(60_000 - 55); // within milliseconds of the second start
      await b.act<unknown>(stop === 'all' ? b.dev.stopAll() : b.dev.setSwitch('dose', false));
      const starts = b.real.starts.length;
      await b.go(180);
      expect(b.sim.slave.get(1000)).toBe(0);
      expect(b.real.starts.length).toBe(starts);
      expect(b.dev.snapshot.switches.dose).toBe(false);
    }
  });

  it('a pause while waiting holds the interval', async () => {
    const b = await bench();
    await b.set({ dose: 2, doseRate: 30, doses: 2, interval: 1 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(20);
    await b.act(b.dev.runAction('pause'));
    await b.go(100);
    expect(b.real.starts).toHaveLength(1);
    await b.act(b.dev.runAction('resume'));
    await b.go(60);
    expect(b.real.starts).toHaveLength(2);
    expect(b.real.starts[1] - b.real.starts[0]).toBeCloseTo(160, 0);
  });

  it('a program\'s dose is one dose, whatever repeat count was left on the card; Hold pauses it', async () => {
    const b = await bench();
    await b.set({ dose: 9, doseRate: 5, doses: 4, interval: 1 });
    const run = new ProgramRunner({ devices: [b.dev], note: () => {} }, {
      name: 'One dose', equipment: { feed: { kind: 'pump-channel' } }, steps: [{ do: { feed: { dose: '5 mL', rate: '30 mL/min' } }, goOnWhen: 'done' }],
    } as unknown as ConstructorParameters<typeof ProgramRunner>[1], { feed: { deviceId: 'hp', fn: 'ch1' } });
    await b.act(run.start());
    await b.go(4);
    await b.act(run.hold());
    expect(b.sim.slave.get(1000)).toBe(0);
    await b.go(20);
    await b.act(run.resume());
    await b.go(120);
    await b.act(run.tick(1));
    expect(run.state).toBe('finished');
    expect(b.real.in).toBeGreaterThan(4.9);
    expect(b.real.in).toBeLessThan(5.2);
  });

  it('the volume limit ends the series', async () => {
    const b = await bench();
    b.dev.setRuleOn('volume', true);
    b.dev.setSafetySetting('volumeMax', 3);
    await b.set({ dose: 2, doseRate: 30, doses: 5, interval: 1 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(240);
    expect(b.dev.tripped.volume).toBeTruthy();
    expect(b.dev.snapshot.switches.dose).toBe(false);
    expect(b.real.in).toBeLessThan(3.7);
  });
});

describe('Dose now', () => {
  it('gives exactly one dose, also with a series set on the card, and can be pressed again', async () => {
    const b = await bench();
    await b.set({ dose: 2, doseRate: 30, doses: 5 }); // no interval needed for one dose
    for (const total of [2, 4]) {
      await b.act(b.dev.runAction('doseNow'));
      expect(b.dev.snapshot.switches.dose).toBe(true);
      await expect(b.act(b.dev.runAction('doseNow'))).rejects.toThrow(/already going in/);
      await b.go(90);
      expect(b.dev.snapshot.switches.dose).toBe(false);
      expect(b.real.in).toBeGreaterThan(total - 0.05);
      expect(b.real.in).toBeLessThan(total + 0.2);
    }
    expect(b.real.starts).toHaveLength(2);
  });

  it('while a series waits, brings its next dose forward: same total, and the interval counts from it', async () => {
    const b = await bench();
    await b.set({ dose: 2, doseRate: 30, doses: 3, interval: 1 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(20);
    await b.act(b.dev.runAction('doseNow'));
    await b.go(200);
    expect(b.real.starts).toHaveLength(3);
    expect(b.real.starts[1] - b.real.starts[0]).toBeCloseTo(20, 0);
    expect(b.real.starts[2] - b.real.starts[1]).toBeCloseTo(60, 0);
    expect(b.real.in).toBeLessThan(6.3);
  });

  it('can be paused and resumed, and is refused during a safety stop or with the pump reversed', async () => {
    const b = await bench();
    await b.set({ dose: 5, doseRate: 30, doses: 3, interval: 1 });
    await b.act(b.dev.runAction('doseNow'));
    await b.go(4);
    await b.act(b.dev.runAction('pause'));
    await expect(b.act(b.dev.runAction('doseNow'))).rejects.toThrow(/paused/);
    await b.act(b.dev.runAction('resume'));
    await b.go(120);
    expect(b.real.in).toBeGreaterThan(4.9);
    expect(b.real.in).toBeLessThan(5.2);
    const given = b.real.in;
    b.dev.tripped.volume = 'test';
    await expect(b.act(b.dev.runAction('doseNow'))).rejects.toThrow(/safety stop/);
    b.dev.tripped = {};
    await b.set({ dir: 0 });
    await b.go(2);
    await expect(b.act(b.dev.runAction('doseNow'))).rejects.toThrow(/OUT of the flask/);
    expect(b.real.in).toBe(given);
    expect(b.real.out).toBe(0);
  });

  it('a start the pump took but did not answer is stopped again, not left running untimed', async () => {
    for (const how of ['now', 'switch'] as const) {
      const b = await bench();
      await b.set({ dose: 5, doseRate: 30 });
      const ask = b.dev.transport.request.bind(b.dev.transport);
      b.dev.transport.request = async (cmd, reply) => {
        const r = await ask(cmd, reply);
        if (cmd === 'W1000=1') throw new Error('No reply');
        return r;
      };
      await expect(b.act(how === 'now' ? b.dev.runAction('doseNow') : b.dev.setSwitch('dose', true))).rejects.toThrow(/No reply/);
      expect(b.sim.slave.get(1000)).toBe(0);
      expect(b.dev.snapshot.switches.dose).toBe(false);
      await b.go(20);
      expect(b.real.in).toBeLessThan(0.1);
    }
  });
});

describe('direction', () => {
  it('can be reversed only while the pump stands still; what is pulled back is not counted as dispensed', async () => {
    const b = await bench();
    await b.set({ speed: 60 });
    await b.act(b.dev.setSwitch('run', true));
    await b.go(3);
    await expect(b.act(b.dev.setSetpoint('dir', 0))).rejects.toThrow(/Stop the pump/);
    await b.act(b.dev.setSwitch('run', false));
    await b.go(3);
    const given = b.dev.snapshot.values.dispensed!;
    await b.set({ dir: 0 });
    expect(b.sim.slave.get(1001)).toBe(0);
    await b.go(2);
    await b.act(b.dev.setSwitch('run', true));
    await b.go(10);
    expect(b.dev.snapshot.values.flow).toBeCloseTo(-30, 3);
    expect(b.dev.snapshot.values.dispensed).toBeCloseTo(given, 6);
    expect(b.dev.snapshot.values.pulledBack!).toBeGreaterThan(4);
  });

  it('reversed on its own key during a dose: stops at the next poll and waits for a person', async () => {
    const b = await bench();
    await b.set({ dose: 10, doseRate: 30 });
    await b.act(b.dev.setSwitch('dose', true));
    await b.go(5);
    b.sim.slave.set(1001, 0);
    await b.go(10);
    expect(b.sim.slave.get(1000)).toBe(0);
    expect(b.dev.snapshot.values.pauseWhy).toBe(3);
    expect(b.real.out).toBeLessThan(0.8);
    await expect(b.act(b.dev.runAction('resume'))).rejects.toThrow(/OUT of the flask/);
    await b.set({ dir: 1 });
    await b.go(2);
    await b.act(b.dev.runAction('resume'));
    await b.go(20);
    expect(b.dev.snapshot.switches.dose).toBe(false);
  });
});
