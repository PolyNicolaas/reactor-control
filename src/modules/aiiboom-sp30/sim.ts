import { ETX, STX, decodeReply, encodeCommand, frameLength, replyText, xorSum } from '../../core/keyto';
import type { Transport } from '../../core/types';
import { PULSES_PER_STROKE, PULSES_PER_STROKE_N2, STROKE } from './constants';

/**
 * A simulated syringe pump that answers real OEM frames (checksum, sequence and REPEAT bit), so the app
 * and the tests go through the same codec as the hardware. Behaviour follows the SP30-Sn manual (pages
 * as printed): commands run only with R (p. 29), a move sent while moving is refused with error 15,
 * moving the plunger before initializing gives error 7, so does N before Z (FlowPro bench note),
 * initializing resets the speed to 1400 pulses/s (p. 26) and empties the syringe through the output port
 * (p. 23). Speed V: in N0 the plunger moves V increments/s (3000 per stroke, bench D71); in N2 V pulses/s
 * with 12000 per stroke (FlowPro), i.e. 2V microsteps/s.
 * "?0" is not a report command here (p. 21): the sim refuses it, so the app must ask with "?".
 *
 * Fault for tests: `jam()` makes the next plunger move stop with a plunger overload (error 9) part way.
 * `silent = true` stops all replies (cable off). The plunger moves in real time (see `timeScale`).
 */
export class Sp30Slave {
  address = 1;
  ports = 6;
  initialized = false;
  pos = 0;          // increments, 0 = plunger at the top (syringe empty)
  port = 1;
  speed = 1400;     // V, pulses/s (default, p. 26)
  mode = 0;         // N
  error = 0;        // persistent error (overloads, init error), cleared by initializing
  silent = false;
  /** Runs the pump's clock this many times faster than real time (tests; 1 = real time). */
  timeScale = 1;
  /** The plunger moves this many times faster than V says (tests: a wrong speed scale, D71). */
  speedFactor = 1;
  /** Times a G0 (loop forever) was received. The app must never send one. */
  foreverLoops = 0;
  /** Every syringe-emptying the pump did into a port, for tests: [port, increments]. */
  readonly pushedOut: [number, number][] = [];
  private queue: Action[] = [];
  private jamNext = false;
  private last?: { sq: number; reply: Uint8Array };

  get busy(): boolean {
    return this.queue.length > 0;
  }

  jam(): void {
    this.jamNext = true;
  }

  status(transient = 0): number {
    const e = transient || this.error || (!this.initialized && !this.busy ? 7 : 0);
    return 0x40 | (this.busy ? 0 : 0x20) | e;
  }

  /** Run the queued actions for dt seconds. */
  step(dt: number): void {
    let left = dt;
    while (left > 0 && this.queue.length) {
      const a = this.queue[0];
      if (a.kind === 'speed') {
        this.speed = a.v;
        this.queue.shift();
        continue;
      }
      if (a.kind === 'wait') {
        const used = Math.min(left, a.s);
        a.s -= used;
        left -= used;
        if (a.s <= 1e-9) {
          a.done?.();
          this.queue.shift();
        }
        continue;
      }
      // plunger move towards a.to at this.speed pulses/s
      const incPerS = this.speedFactor * (this.mode === 2 ? (this.speed * 8 * STROKE) / PULSES_PER_STROKE_N2 : (this.speed * STROKE) / PULSES_PER_STROKE);
      const dir = Math.sign(a.to - this.pos);
      const need = Math.abs(a.to - this.pos) / incPerS;
      const used = Math.min(left, need);
      const moved = Math.round(used * incPerS) * dir;
      const from = this.pos;
      this.pos = used >= need ? a.to : this.pos + moved;
      if (this.pos < from) this.pushedOut.push([this.port, from - this.pos]);
      left -= used;
      if (a.jamAt !== undefined && (dir > 0 ? this.pos >= a.jamAt : this.pos <= a.jamAt)) {
        this.pos = a.jamAt;
        this.error = 9;
        this.queue = [];
        return;
      }
      if (this.pos === a.to) this.queue.shift();
    }
  }

  /** Answer one frame; undefined = no reply. */
  handle(frame: Uint8Array): Uint8Array | undefined {
    if (this.silent) return undefined;
    const f = Array.from(frame);
    if (f[0] !== STX || f[f.length - 2] !== ETX || xorSum(f.slice(0, -1)) !== f[f.length - 1]) return undefined; // garbled: no reply
    if (f[1] !== 0x30 + this.address) return undefined;
    const seq = f[2];
    const repeat = (seq & 0x08) !== 0;
    const sq = seq & 0x07;
    if (repeat && this.last && this.last.sq === sq) return this.last.reply; // same command again: not executed twice
    const cmd = String.fromCharCode(...f.slice(3, -2));
    const { status, data } = this.run(cmd);
    const body = [STX, 0x30, status, ...Array.from(data, (c) => c.charCodeAt(0)), ETX];
    const reply = Uint8Array.from([...body, xorSum(body)]);
    this.last = { sq, reply };
    return reply;
  }

  private run(cmd: string): { status: number; data: string } {
    // Queries (p. 21): answered with data, never executed as moves. "?" = absolute position (-1 here).
    const q = /^\?(\d*)$/.exec(cmd);
    if (q || cmd === 'Q') {
      const n = q ? (q[1] === '' ? -1 : Number(q[1])) : 29;
      const data: Record<number, string> = { [-1]: String(this.pos), 2: String(this.speed), 4: String(this.pos), 6: String(this.port), 23: 'SP30SXH0.3V1.2.2_STD_6', 24: '80', 28: String(this.mode), 29: '' };
      if (!(n in data)) return { status: this.status(2), data: '' };
      return { status: this.status(), data: data[n] };
    }
    if (!cmd.endsWith('R')) return { status: this.status(), data: '' }; // stored, not executed (p. 22)
    const body = cmd.slice(0, -1);
    let toks = [...body.matchAll(/([A-Za-z!])(\d+(?:,\d+)*)?/g)];
    if (toks.map((t) => t[0]).join('') !== body) return { status: this.status(2), data: '' };
    // Loops (p. 30): g marks the start, G<n> repeats what is between n times; G0 = forever (capped here, and
    // recorded so a test can prove the app never sends it).
    const gi = toks.findIndex((t) => t[1] === 'g');
    const Gi = toks.findIndex((t) => t[1] === 'G');
    if (Gi >= 0) {
      const n = Number(toks[Gi][2] ?? 0);
      if (n === 0) this.foreverLoops++;
      const loopBody = toks.slice(gi + 1, Gi);
      toks = [...toks.slice(0, gi < 0 ? 0 : gi), ...Array.from({ length: n === 0 ? 1000 : n }, () => loopBody).flat(), ...toks.slice(Gi + 1)];
    }
    if (toks.some((t) => t[1] === 'T')) {
      this.queue = [];
      return { status: this.status(), data: '' };
    }
    const moves = toks.some((t) => 'ZYWwABEIOPDapd'.includes(t[1]));
    if (moves && this.busy) return { status: this.status(15), data: '' };
    // Check everything before doing anything, as the pump parses the whole string first (p. 17).
    let initialized = this.initialized;
    for (const [, c, arg] of toks) {
      const n = arg === undefined ? undefined : Number(arg.split(',')[0]);
      if ('ZYW'.includes(c)) initialized = true;
      if (('AaPpDd'.includes(c) || c === 'N') && !initialized) return { status: this.status(7), data: '' };
      if ('Aa'.includes(c) && (n === undefined || n > 3000)) return { status: this.status(3), data: '' };
      if (c === 'V' && (n === undefined || n < 5 || n > 6000)) return { status: this.status(3), data: '' };
      if ('BIOE'.includes(c) && n !== undefined && (n < 1 || n > this.ports)) return { status: this.status(3), data: '' };
      if (!'NZYWVABIOETPDapdM'.includes(c)) return { status: this.status(2), data: '' };
    }
    let target = this.pos;
    for (const [, c, arg] of toks) {
      const args = (arg ?? '').split(',').filter(Boolean).map(Number);
      const n = args[0];
      if (c === 'N') this.mode = n ?? 0;
      else if (c === 'V') this.queue.push({ kind: 'speed', v: n! });
      else if (c === 'M') this.queue.push({ kind: 'wait', s: (n ?? 0) / 1000 });
      else if ('ZY'.includes(c)) {
        const out = args[2] || this.ports;
        this.queue.push({ kind: 'wait', s: 0.3, done: () => { this.port = out; this.error = 0; } });
        this.queue.push({ kind: 'wait', s: 0, done: () => { if (this.pos > 0) this.pushedOut.push([this.port, this.pos]); } });
        this.queue.push({ kind: 'wait', s: 0.5, done: () => { this.pos = 0; this.initialized = true; } });
        this.queue.push({ kind: 'speed', v: 1400 }); // speed back to its default (p. 26)
        target = 0;
      } else if ('BIOE'.includes(c)) {
        const to = n ?? (c === 'O' ? this.ports : 1);
        this.queue.push({ kind: 'wait', s: 0.25, done: () => { this.port = to; } });
      } else if ('AaPpDd'.includes(c)) {
        target = 'Aa'.includes(c) ? n! : 'Pp'.includes(c) ? Math.min(3000, target + n!) : Math.max(0, target - n!);
        const move: Move = { kind: 'move', to: target };
        if (this.jamNext) {
          this.jamNext = false;
          move.jamAt = Math.round((this.pos + target) / 2);
        }
        this.queue.push(move);
      }
    }
    return { status: this.status(), data: '' };
  }
}

interface Wait { kind: 'wait'; s: number; done?: () => void }
interface Move { kind: 'move'; to: number; jamAt?: number }
interface Speed { kind: 'speed'; v: number }
type Action = Wait | Move | Speed;

/** The Transport a simulated card uses: text command → real OEM frame → Sp30Slave → real reply → text. */
export class Sp30SimTransport implements Transport {
  readonly kind = 'sim' as const;
  onDisconnect?: () => void;
  onLog?: (dir: 'tx' | 'rx' | 'info', text: string) => void;
  private last = Date.now();
  private sq = 0;

  constructor(readonly slave: Sp30Slave) {}

  async open(): Promise<void> {
    this.last = Date.now();
    this.onLog?.('info', `simulated syringe pump at address ${this.slave.address}`);
  }

  async close(): Promise<void> {}

  async request(cmd: string): Promise<string | null> {
    const now = Date.now();
    this.slave.step(Math.min(10, (now - this.last) / 1000) * this.slave.timeScale);
    this.last = now;
    this.onLog?.('tx', cmd);
    await new Promise((r) => setTimeout(r, 5));
    this.sq = (this.sq + 1) & 7;
    const reply = this.slave.handle(encodeCommand(this.slave.address, cmd, this.sq));
    if (!reply) throw new Error(`No reply from syringe pump ${this.slave.address} to ${cmd}`);
    if (frameLength(Array.from(reply)) !== reply.length) throw new Error('simulator framed a bad reply');
    const text = replyText(decodeReply(reply));
    this.onLog?.('rx', text);
    return text;
  }
}

export class Sp30Sim {
  readonly slave = new Sp30Slave();
  readonly transport = new Sp30SimTransport(this.slave);
}
