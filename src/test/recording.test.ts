import { describe, expect, it } from 'vitest';
import { App } from '../core/app';
import { memoryRunStore } from '../core/runStore';
import { changesCsv } from '../ui/csv';
import { eurostar60 } from '../modules/eurostar-60-control/module';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('always-on recording, kept as it is made (D73)', () => {
  it('starts with the first unit, records every change with who made it, and carries on after a reload', { timeout: 30_000 }, async () => {
    const store = memoryRunStore();
    const app = new App(store);
    expect(app.run).toBeUndefined();
    const dev = await app.addDevice({ model: 'eurostar60', label: 'Stirrer', transport: eurostar60.simulate() });
    expect(app.run).toBeDefined();
    await wait(300);
    await dev.setSetpoint('speed', 300);
    await wait(3500); // past the app's own-write window
    await dev.raw('OUT_SP_4 500'); // changed on the unit's keypad
    for (let i = 0; i < 120 && !app.run!.changes.some((c) => c.source === 'unit'); i++) await wait(100);
    await dev.setSwitch('motor', true);
    await dev.setSwitch('motor', false, 'program');
    const ch = app.run!.changes;
    expect(ch.map((c) => [c.kind, c.key, c.value, c.source])).toEqual([
      ['setpoint', 'speed', 300, 'person'],
      ['setpoint', 'speed', 500, 'unit'],
      ['switch', 'motor', 1, 'person'],
      ['switch', 'motor', 0, 'program'],
    ]);
    expect(ch[0].fn).toBe('stirring');
    expect(changesCsv(app.run!).split('\n')).toHaveLength(5);
    // Written to the store; a new page (a reload) carries on with the same recording.
    await app.flush();
    const startedAt = app.run!.startedAt;
    const rows = app.run!.rows.length;
    await dev.disconnect(false);
    const app2 = new App(store);
    expect(await app2.resumeRecording()).toBe(true);
    expect(app2.run!.startedAt).toBe(startedAt);
    expect(app2.run!.changes).toHaveLength(4);
    expect(app2.run!.rows.length).toBe(rows);
    expect(app2.run!.notes.at(-1)!.text).toMatch(/Page reloaded: recording continues/);
    expect(app2.history.length).toBe(rows); // the chart's last hour comes back
    // A unit added now joins the same recording.
    const dev2 = await app2.addDevice({ model: 'eurostar60', label: 'Stirrer', transport: eurostar60.simulate() });
    expect(app2.run!.startedAt).toBe(startedAt);
    await dev2.disconnect(false);
  });

  it('New recording keeps the previous one and deletes older ones', async () => {
    const store = memoryRunStore();
    const app = new App(store);
    app.startRun();
    const first = app.run!.startedAt;
    await wait(5);
    await app.newRun();
    const second = app.run!.startedAt;
    expect(app.previous!.startedAt).toBe(first);
    expect(app.previous!.endedAt).toBeDefined();
    await wait(5);
    await app.newRun();
    await wait(50);
    const kept = (await store.headers()).map((h) => h.startedAt).sort();
    expect(kept).toEqual([second, app.run!.startedAt]);
    // After a reload both come back: the open one continues, the ended one is the previous recording.
    const app2 = new App(store);
    await app2.resumeRecording();
    expect(app2.run!.startedAt).toBe(app.run!.startedAt);
    expect(app2.previous!.startedAt).toBe(second);
  });
});
