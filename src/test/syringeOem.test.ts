import { describe, expect, it } from 'vitest';
import { SyringeOemTransport, decodeReply, describeStatus, encodeCommand, errorCode, hex, isIdle } from '../core/syringeOem';
import { SYRINGE_OEM, SYRINGE_OEM_LINK } from '../core/protocol';
import { portConflict, transportFor } from '../core/serialTransport';
import { MODBUS_LINK } from '../core/protocol';
import { Sp30Slave } from '../modules/sp30/sim';

describe('Syringe-pump OEM frames', () => {
  it('encodes the manual\'s example commands byte for byte', () => {
    expect(hex(encodeCommand(1, 'ZR', 0))).toBe('02 31 30 5A 52 03 08');
    expect(hex(encodeCommand(1, 'U41R', 0))).toBe('02 31 30 55 34 31 52 03 02');
    expect(hex(encodeCommand(1, 'IR', 0))).toBe('02 31 30 49 52 03 1B');
  });

  it('sets the sequence number and the REPEAT bit (Table 10, p. 20)', () => {
    expect(encodeCommand(1, 'ZR', 5)[2]).toBe(0x35);
    expect(encodeCommand(1, 'ZR', 5, true)[2]).toBe(0x3d);
    expect(encodeCommand(15, 'Q', 0)[1]).toBe(0x3f); // address 15 = "?" (Table 3)
    expect(() => encodeCommand(16, 'Q', 0)).toThrow(/1–15/);
  });

  it('decodes the manual\'s replies: idle 02 30 60 03 51, busy 02 30 40 03 71', () => {
    const idle = decodeReply([0x02, 0x30, 0x60, 0x03, 0x51]);
    expect(idle).toEqual({ status: 0x60, data: '' });
    expect(isIdle(idle.status)).toBe(true);
    const busy = decodeReply([0x02, 0x30, 0x40, 0x03, 0x71]);
    expect(isIdle(busy.status)).toBe(false);
    expect(() => decodeReply([0x02, 0x30, 0x60, 0x03, 0x52])).toThrow(/checksum/);
    expect(describeStatus(0x69)).toMatch(/idle · plunger overload/);
    expect(errorCode(0x4f)).toBe(15);
  });

  it('decodes the reply of our SP30 on the bench (2026-12-09), after the stray 0xFF it sends first', () => {
    const raw = 'FF 02 30 60 53 50 33 30 53 58 48 30 2E 33 56 31 2E 32 2E 32 5F 53 54 44 5F 36 03 2D'.split(' ').map((h) => parseInt(h, 16));
    const frame = raw.slice(raw.indexOf(0x02)); // the bus drops bytes before STX
    expect(decodeReply(frame)).toEqual({ status: 0x60, data: 'SP30SXH0.3V1.2.2_STD_6' });
  });

  it('refuses a write whose status carries an error, in words', () => {
    expect(() => SYRINGE_OEM.checkAck('A300R', 'S103')).toThrow(/not initialized/);
    expect(() => SYRINGE_OEM.checkAck('A300R', 'S79')).toThrow(/busy/);
    expect(() => SYRINGE_OEM.checkAck('A300R', 'S64')).not.toThrow();
  });

  it('lets syringe pumps share a cable at different addresses, never with Modbus pumps', () => {
    expect(portConflict(SYRINGE_OEM_LINK(1), SYRINGE_OEM_LINK(2))).toBe(false);
    expect(portConflict(SYRINGE_OEM_LINK(1), SYRINGE_OEM_LINK(1))).toBe(true);
    expect(portConflict(SYRINGE_OEM_LINK(1), MODBUS_LINK(2))).toBe(true);
    expect(SYRINGE_OEM_LINK(3).options.parity).toBe('none');
  });
});

/** A fake Web Serial port wired to a simulated pump; can drop the next reply. */
function fakePort(slave: Sp30Slave) {
  let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
  const st = { dropNext: false, writes: [] as string[] };
  const p = {
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    async open(opts: SerialOptions) {
      if (opts.parity !== 'none' || opts.dataBits !== 8) throw new Error('syringe pump is 8N1');
      p.readable = new ReadableStream<Uint8Array>({ start: (c) => { ctl = c; } });
      p.writable = new WritableStream<Uint8Array>({
        write: (b) => {
          st.writes.push(hex(b));
          const r = slave.handle(b);
          if (!r) return;
          if (st.dropNext) {
            st.dropNext = false;
            return;
          }
          setTimeout(() => ctl?.enqueue(r), 3);
        },
      });
    },
    async close() {
      p.readable = null;
      p.writable = null;
    },
    getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
  };
  return { port: p as unknown as SerialPort, st };
}

describe('Syringe-pump bus over a (fake) serial port', () => {
  it('asks, and turns replies into "S<status> <data>"', async () => {
    const slave = new Sp30Slave();
    const { port } = fakePort(slave);
    const t = transportFor(port, SYRINGE_OEM_LINK(1), 200);
    expect(t).toBeInstanceOf(SyringeOemTransport);
    await t.open();
    expect(await t.request('?23', true)).toBe('S103 SP30SXH0.3V1.2.2_STD_6'); // idle + error 7: not initialized yet
    expect(await t.request('ZR', true)).toBe('S64'); // busy
    await t.close();
  });

  it('a lost reply is asked again with the REPEAT bit, and the pump does not move twice', async () => {
    const slave = new Sp30Slave();
    slave.initialized = true;
    const { port, st } = fakePort(slave);
    const t = new SyringeOemTransport(port, SYRINGE_OEM_LINK(1).options, 1, 150);
    await t.open();
    st.dropNext = true;
    const reply = await t.request('P300R', true); // relative aspirate: a double execution would go to 600
    expect(reply).toBe('S64');
    expect(st.writes.length).toBe(2);
    expect(st.writes[1].split(' ')[2]).toBe((0x38 | Number.parseInt(st.writes[0].split(' ')[2], 16) & 7).toString(16).toUpperCase());
    slave.step(5);
    expect(slave.pos).toBe(300);
    await t.close();
  });

  it('a pump that never answers gives a readable error after one repeat', async () => {
    const slave = new Sp30Slave();
    slave.silent = true;
    const { port, st } = fakePort(slave);
    const t = new SyringeOemTransport(port, SYRINGE_OEM_LINK(1).options, 1, 80);
    await t.open();
    await expect(t.request('Q', true)).rejects.toThrow(/No reply from syringe pump 1 to Q/);
    expect(st.writes.length).toBe(2);
    await t.close();
  });
});
