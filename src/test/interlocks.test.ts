// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { App } from '../core/app';
import type { DeviceInstance } from '../core/device';
import { getDriver } from '../modules';

// Interlocks between units engage only while both are actually there: connected and answering (D77).

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms: number, what: string) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(20);
  }
};
async function page() {
  const app = new App();
  const add = async (model: string, label: string) => {
    const d = await app.addDevice({ model, label, transport: getDriver(model).simulate() });
    d.pollMs = 100;
    return d;
  };
  const pump = await add('innofluidHandyPump', 'Pump');
  const done = async () => {
    for (const d of [...app.devices]) await app.removeDevice(d);
  };
  return { app, add, pump, done };
}
const rule = (d: DeviceInstance) => d.ruleStatus.noStirring;

describe('pump and stirrer interlock', () => {
  it('no stirrer, or a stirrer card whose unit is not connected: the pump runs freely', async () => {
    const { add, pump, done } = await page();
    const st = await add('eurostar60', 'Stirrer');
    await st.disconnect(false); // its card stays on the page
    pump.setSafetySetting('noStirS', 1);
    await wait(1200);
    expect(rule(pump).text).toMatch(/Not engaged: no stirrer connected/);
    expect(st.watchedBy()).toEqual([]);
    await pump.setSwitch('run', true);
    await wait(2000);
    expect(pump.tripped).toEqual({});
    expect(pump.snapshot.switches.run).toBe(true);
    await done();
  }, 15000);

  it('a connected stirrer that stands still stops the pump', async () => {
    const { add, pump, done } = await page();
    const st = await add('eurostar60', 'Stirrer');
    pump.setSafetySetting('noStirS', 1);
    await wait(1200);
    expect(st.watchedBy().map((w) => w.dev.label)).toEqual(['Pump']);
    await pump.setSwitch('run', true);
    await until(() => !!pump.tripped.noStirring, 5000, 'trip');
    await done();
  }, 15000);

  it('a stirrer unplugged while the pump doses still stops the pump; after a reset the rule stands down', async () => {
    const { add, pump, done } = await page();
    const st = await add('eurostar60', 'Stirrer');
    pump.setSafetySetting('noStirS', 1);
    await st.setSetpoint('speed', 300);
    await st.setSwitch('motor', true);
    await until(() => (st.snapshot.values.speed ?? 0) > 100, 8000, 'stirring');
    await pump.setSwitch('run', true);
    await wait(500);
    expect(rule(pump).state).toBe('ok');
    await st.disconnect(false); // cable pulled
    await until(() => !!pump.tripped.noStirring, 5000, 'trip');
    await until(() => !pump.snapshot.switches.run, 1000, 'pump off');
    await wait(500);
    pump.resetSafety();
    await wait(300);
    expect(rule(pump).text).toMatch(/Not engaged/);
    await pump.setSwitch('run', true);
    await wait(1800);
    expect(pump.tripped).toEqual({});
    await done();
  }, 25000);

  it('a simulated stirrer neither holds nor clears a real pump', async () => {
    const { add, pump, done } = await page();
    const st = await add('eurostar60', 'Stirrer');
    const r = pump.driver.safety!.rules.find((x) => x.key === 'noStirring')!;
    expect(pump.partners(r)).toEqual([st]);
    const t = pump.transport;
    pump.transport = new Proxy(t, { get: (o, k) => (k === 'kind' ? 'serial' : Reflect.get(o, k, o)) });
    expect(pump.partners(r)).toEqual([]);
    pump.transport = t;
    await done();
  }, 15000);

  it('between the doses of a series it counts as dosing: the next dose does not start unstirred', async () => {
    const { add, pump, done } = await page();
    await add('eurostar60', 'Stirrer');
    pump.setSafetySetting('noStirS', 2);
    for (const [k, v] of Object.entries({ mlPerRev: 0.5, flaskSide: 1, dose: 0.5, doseRate: 30, doses: 3, interval: 0.2 })) await pump.setSetpoint(k, v);
    await wait(300);
    await pump.setSwitch('dose', true); // 1 s of pumping, then a wait
    await until(() => pump.snapshot.values.doseState === 2, 3000, 'waiting');
    await until(() => !!pump.tripped.noStirring, 4000, 'trip');
    await until(() => !pump.snapshot.switches.dose, 1000, 'dose off');
    await done();
  }, 20000);
});
