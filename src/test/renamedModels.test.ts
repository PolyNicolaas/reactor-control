// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { App } from '../core/app';
import { parseProgram, renameModels } from '../core/program';
import { protocolOf } from '../core/protocol';
import { currentModel, drivers, getDriver } from '../modules';

// Pages and programs saved before the SP30's ids changed (D78) must still load.
const OLD = 'formerSp30';

describe('renamed models', () => {
  it('an earlier SP30 id means today\'s driver; every other id is left alone', () => {
    expect(getDriver(OLD).model).toBe('sp30');
    for (const d of drivers) expect(currentModel(d.model)).toBe(d.model);
    expect(() => getDriver('nothing')).toThrow(/Unknown device model/);
  });

  it('a saved page gets the current model and protocol, and keeps the address', () => {
    const options = { baudRate: 9600, dataBits: 8, parity: 'none' };
    localStorage.setItem('reactor-control.page', JSON.stringify({ name: 'x', devices: [
      { id: 'a', model: OLD, label: 'Syringe', color: '#000', sim: false, link: { options, lineEnd: '', protocol: 'former', address: 3 } },
      { id: 'b', model: 'eurostar60', label: 'Stirrer', color: '#000', sim: false, link: { options, lineEnd: '\r\n', protocol: 'namur' } },
    ] }));
    const [pump, stirrer] = new App().loadSaved()!.devices;
    expect(pump.model).toBe('sp30');
    expect(pump.link!.address).toBe(3);
    expect(protocolOf(pump.link).id).toBe('syringe-oem');
    expect(stirrer.link!.protocol).toBe('namur');
    localStorage.clear();
  });

  it('a saved program prefers the renamed pump', () => {
    const p = parseProgram(JSON.stringify({ name: 'x', equipment: { r: { kind: 'syringe-pump', prefer: [OLD] } }, steps: [{ goOnWhen: { time: '1 s' } }] }));
    expect(renameModels(p, currentModel).equipment.r.prefer).toEqual(['sp30']);
  });
});
