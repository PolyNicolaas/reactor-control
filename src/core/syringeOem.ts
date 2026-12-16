import type { Transport } from './types';

/**
 * The OEM serial protocol of the SP30 syringe pump (src/modules/sp30/README.md). "p." = the SP30-Sn Series
 * Manual. "Keyto p." = the 5A33 manual of Keyto, a different maker whose pump is not related to the SP30: read only
 * for what the SP30 manual leaves open. RS-232 or RS-485, 9600 baud, 8 data bits, NO parity, 1 stop bit (p. 13–14).
 *
 *   command  STX · address · sequence · command text · ETX · checksum      (p. 14)
 *   reply    STX · "0"     · status   · data text    · ETX · checksum      (p. 14)
 *
 * - address: "1" (0x31) for dial position 0 … "?" (0x3F) for position E: address 1–15 (p. 9).
 * - sequence: 0x30 | REP << 3 | SQ (Keyto p. 20; the SP30 manual shows a fixed 31, p. 14, and our pump accepts this one). A command sent again with REP = 1 and the same SQ is
 *   NOT executed twice; the pump returns the last status. So a write whose reply was lost can be repeated
 *   safely, which is why this protocol and not the DT one (no checksum, nothing to stop a double move).
 *   That the SP30 honours REP is still a bench check.
 * - checksum: XOR of every byte before it (example: 02 31 30 5A 52 03 → 08).
 * - status: bit 5 = idle (1) / busy (0), bits 3–0 = error code (p. 31–32): 0x60 idle, 0x40 busy.
 *
 * The rest of the app works in text: modules send the pump's own command letters ("ZR", "A300R", "?",
 * "Q") and get back "S<status> <data>", e.g. "S96 3000" (idle, data 3000) or "S64" (busy, no data). The
 * address is not in the command: each card owns one, and its transport adds it. Several pumps may share
 * one RS-485 cable (p. 3: up to 15 addresses); they share a SyringeOemBus, one frame on the wire at a time.
 */

export const STX = 0x02;
export const ETX = 0x03;

/** XOR of all bytes (the OEM "heterodyne checksum"). */
export function xorSum(bytes: ArrayLike<number>): number {
  let x = 0;
  for (let i = 0; i < bytes.length; i++) x ^= bytes[i] & 0xff;
  return x;
}

/** Address 1–15 → the address character on the wire ("1" … "?"). */
export function addressChar(address: number): number {
  if (!Number.isInteger(address) || address < 1 || address > 15) throw new Error(`Syringe pump address must be 1–15 (dial 0–E), not ${address}`);
  return 0x30 + address;
}

export function encodeCommand(address: number, cmd: string, sq: number, repeat = false): Uint8Array {
  if (!cmd || /[^\x20-\x7e]/.test(cmd)) throw new Error(`"${cmd}" is not a syringe pump command (plain ASCII, e.g. ZR, A300R, Q)`);
  if (cmd.length > 250) throw new Error('Command strings are at most 255 bytes');
  const body = [STX, addressChar(address), 0x30 | (repeat ? 0x08 : 0) | (sq & 0x07), ...Array.from(cmd, (c) => c.charCodeAt(0)), ETX];
  return Uint8Array.from([...body, xorSum(body)]);
}

/** A complete reply frame in `buf` starting at index 0, or undefined if it is not all in yet. */
export function frameLength(buf: number[]): number | undefined {
  const e = buf.indexOf(ETX, 1);
  return e >= 0 && buf.length > e + 1 ? e + 2 : undefined;
}

export interface SyringeOemReply {
  status: number;
  data: string;
}

export function decodeReply(frame: ArrayLike<number>): SyringeOemReply {
  const f = Array.from(frame);
  if (f[0] !== STX || f[f.length - 2] !== ETX) throw new Error('Reply is not framed STX … ETX');
  if (xorSum(f.slice(0, -1)) !== f[f.length - 1]) throw new Error('Bad checksum in the reply');
  if (f[1] !== 0x30) throw new Error(`Reply addressed to ${String.fromCharCode(f[1])}, not the host ("0")`);
  const status = f[2];
  if ((status & 0xd0) !== 0x40) throw new Error(`Status byte ${status.toString(16)} is not a status (bits 7,6,4 must be 0,1,0)`);
  return { status, data: String.fromCharCode(...f.slice(3, -2)) };
}

export const replyText = (r: SyringeOemReply) => `S${r.status}${r.data ? ` ${r.data}` : ''}`;

/** "S96 3000" → { status: 96, data: "3000" }. */
export function parseReplyText(text: string): SyringeOemReply | undefined {
  const m = /^S(\d+)(?: (.*))?$/.exec(text.trim());
  return m ? { status: Number(m[1]), data: m[2] ?? '' } : undefined;
}

export const isIdle = (status: number) => (status & 0x20) !== 0;
export const errorCode = (status: number) => status & 0x0f;

/** Error codes (p. 31–32), with what to do about each. */
export const ERRORS: Record<number, string> = {
  1: 'initialization error (plunger stuck? initialize again)',
  2: 'invalid command',
  3: 'invalid operand (value outside the command\'s range)',
  4: 'invalid command sequence',
  6: 'non-volatile memory error (restart the pump)',
  7: 'not initialized (switch Drive on to initialize)',
  8: 'valve command failed (valve blocked or not homed; initialize to clear)',
  9: 'plunger overload (blocked line or too much back pressure; initialize to clear)',
  10: 'valve overload (valve blocked; initialize to clear)',
  11: 'plunger move not allowed (the valve is not connected to the syringe)',
  12: 'internal error (contact the maker)',
  15: 'command overflow (pump busy with a move, or command too long; wait and try again)',
};

export function errorText(code: number): string {
  return `${ERRORS[code] ?? 'unknown error'} (error ${code})`;
}

/** A status byte in words, for logs and the bench terminal. */
export function describeStatus(status: number): string {
  const e = errorCode(status);
  return `${isIdle(status) ? 'idle' : 'busy'}${e ? ` · ${errorText(e)}` : ''}`;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// One cable = one port = one bus, shared by every pump card on it.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Reply wait. A reply is ~10 ms on the wire; the pump's own response time is a bench check. */
export const DEFAULT_TIMEOUT_MS = 400;
/** Keyto p. 43: at least 10 ms between frames. */
const GAP_MS = 12;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const buses = new WeakMap<SerialPort, SyringeOemBus>();

export class SyringeOemBus {
  lastRawHex = '';
  onLog?: (dir: 'tx' | 'rx' | 'info', text: string) => void;
  private users = new Set<SyringeOemTransport>();
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private readLoopDone?: Promise<void>;
  private rx: number[] = [];
  private waiting?: { resolve: () => void };
  private chain: Promise<unknown> = Promise.resolve();
  private opening?: Promise<void>;
  private closing = false;
  private sq = 0;

  static for(port: SerialPort, options: SerialOptions): SyringeOemBus {
    let b = buses.get(port);
    if (!b) {
      b = new SyringeOemBus(port, options);
      buses.set(port, b);
    }
    return b;
  }

  private constructor(
    readonly port: SerialPort,
    private options: SerialOptions,
  ) {}

  async attach(user: SyringeOemTransport): Promise<void> {
    this.users.add(user);
    if (this.reader) return;
    this.opening ??= (async () => {
      if (!this.port.readable) await this.port.open(this.options);
      this.closing = false;
      this.reader = this.port.readable!.getReader();
      this.readLoopDone = this.readLoop();
    })();
    try {
      await this.opening;
    } finally {
      this.opening = undefined;
    }
  }

  async detach(user: SyringeOemTransport): Promise<void> {
    this.users.delete(user);
    if (this.users.size) return;
    this.closing = true;
    const r = this.reader;
    this.reader = undefined;
    try {
      await r?.cancel();
    } catch {
      /* already closed */
    }
    try {
      r?.releaseLock();
    } catch {
      /* already released */
    }
    await this.readLoopDone?.catch(() => {});
    try {
      await this.port.close();
    } catch {
      /* unplugged */
    }
    this.rx = [];
  }

  private async readLoop(): Promise<void> {
    const reader = this.reader;
    try {
      while (reader && this.reader === reader) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        for (const b of value) this.rx.push(b);
        if (this.waiting && this.complete()) {
          const w = this.waiting;
          this.waiting = undefined;
          w.resolve();
        }
      }
    } catch (e) {
      this.onLog?.('info', `read error: ${(e as Error).message}`);
    }
    if (this.closing || this.reader !== reader) return;
    this.reader = undefined;
    try {
      reader?.releaseLock();
    } catch {
      /* already released */
    }
    try {
      await this.port.close();
    } catch {
      /* unplugged */
    }
    this.rx = [];
    for (const u of [...this.users]) u.onDisconnect?.();
    this.users.clear();
  }

  /** Drop anything before a STX, then: is a whole frame in? */
  private complete(): boolean {
    const s = this.rx.indexOf(STX);
    if (s < 0) {
      this.rx = [];
      return false;
    }
    if (s > 0) this.rx = this.rx.slice(s);
    return frameLength(this.rx) !== undefined;
  }

  /**
   * Send one command to one pump and wait for its reply. If the reply is lost or garbled, the command is
   * sent once more with the REPEAT bit and the same sequence number, so the pump does not execute it twice.
   */
  request(address: number, cmd: string, log?: (dir: 'tx' | 'rx' | 'info', text: string) => void, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
    const run = async (): Promise<string> => {
      const sq = (this.sq = (this.sq + 1) & 0x07);
      let lastErr: Error | undefined;
      for (const repeat of [false, true]) {
        const frame = encodeCommand(address, cmd, sq, repeat);
        await sleep(GAP_MS);
        if (this.rx.length) {
          (log ?? this.onLog)?.('info', `dropped bytes nobody asked for: ${hex(this.rx)}`);
          this.rx = [];
        }
        const writable = this.port.writable;
        if (!writable) throw new Error('Port is not open');
        const writer = writable.getWriter();
        try {
          log?.('tx', `${cmd}${repeat ? ' (repeat)' : ''}  [${hex(frame)}]`);
          await writer.write(frame);
        } finally {
          writer.releaseLock();
        }
        try {
          if (!this.complete()) {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(() => {
                this.waiting = undefined;
                const got = this.rx.length ? ` (got ${hex(this.rx)})` : '';
                this.rx = [];
                reject(new Error(`No reply from syringe pump ${address} to ${cmd}${got}`));
              }, timeoutMs);
              this.waiting = { resolve: () => { clearTimeout(t); resolve(); } };
            });
          }
          const n = frameLength(this.rx)!;
          const raw = this.rx.slice(0, n);
          this.rx = this.rx.slice(n);
          this.lastRawHex = hex(raw);
          const r = decodeReply(raw);
          const text = replyText(r);
          log?.('rx', `${text}  (${describeStatus(r.status)})  [${this.lastRawHex}]`);
          return text;
        } catch (e) {
          lastErr = e as Error;
          if (!repeat) log?.('info', `${lastErr.message}; sending ${cmd} again as a repeat`);
        }
      }
      throw lastErr!;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
}

/** One syringe pump on a bus: the Transport a card uses. */
export class SyringeOemTransport implements Transport {
  readonly kind = 'serial' as const;
  onDisconnect?: () => void;
  onLog?: (dir: 'tx' | 'rx' | 'info', text: string) => void;
  readonly bus: SyringeOemBus;
  private open_ = false;

  constructor(
    readonly port: SerialPort,
    options: SerialOptions,
    readonly address: number,
    private timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {
    addressChar(address); // throws on a bad address
    this.bus = SyringeOemBus.for(port, options);
  }

  get lastRawHex(): string {
    return this.bus.lastRawHex;
  }

  async open(): Promise<void> {
    if (this.open_) return;
    await this.bus.attach(this);
    this.open_ = true;
  }

  async close(): Promise<void> {
    if (!this.open_) return;
    this.open_ = false;
    await this.bus.detach(this);
  }

  request(cmd: string, _expectReply: boolean): Promise<string | null> {
    return this.bus.request(this.address, cmd, this.onLog, this.timeoutMs);
  }
}

export function hex(b: ArrayLike<number>): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}
