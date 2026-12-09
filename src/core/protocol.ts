import { NAMUR_SERIAL, type SerialLink } from './types';

/**
 * How a device family talks on the wire. Drivers describe WHAT a device can do; a protocol
 * describes HOW commands are framed, acknowledged and identified. Two families so far:
 * - NAMUR (IKA): 9600 7E1, CR LF, writes are not acknowledged, IN_NAME identifies.
 * - Ismatec (Reglo ICC): 9600 8N1, CR, every command answers "*" (ok), "#" (refused),
 *   "+"/"-" (yes/no, or "cannot run"), case-sensitive commands, "1#" identifies.
 * - Modbus RTU (Innofluid pumps): 9600 8E1, binary frames with a CRC, several units on one RS-485
 *   cable told apart by address. The transport (core/modbus.ts) turns short text commands into frames.
 * - Keyto OEM (Aiiboom SP30 syringe pump): 9600 8N1, STX … ETX frames with an XOR checksum and a
 *   sequence number, address 1–15 from the pump's DIP switch (core/keyto.ts). Replies are "S<status> <data>".
 */
export interface Protocol {
  id: 'namur' | 'ismatec' | 'modbus' | 'keyto';
  /** Command that makes the unit say what it is. */
  identifyCmd: string;
  /** Serial settings tried, in order, when asking an unknown port for its name. */
  probes: { label: string; link: SerialLink }[];
  /** The device answers single-character status replies (*, #, +, -) without a line end. */
  statusReplies: boolean;
  /** Writes get a reply that says whether they worked; check it with checkAck. */
  acked: boolean;
  caseSensitive: boolean;
  /** For the bench terminal: does this raw command expect a reply? */
  expectsReply(cmd: string): boolean;
  /**
   * Does this reply belong to this command? Replies carry no request id, so a late reply or an echo
   * could otherwise be taken as the answer to the next command and shift every reading by one.
   */
  replyFits(cmd: string, reply: string): boolean;
  /** Throws a readable error if the reply to a write means it was refused. */
  checkAck(cmd: string, reply: string | null): void;
  /** Quick buttons in the bench terminal. */
  benchCommands: string[];
  benchHint: string;
  /**
   * Units on a bus told apart by an address the user enters (Modbus pumps, Keyto-type syringe pumps).
   * Such units have no name to ask for and are never auto-detected; several may share one port.
   */
  bus?: {
    min: number;
    max: number;
    /** Label of the address field in Add device. */
    label: string;
    link(address: number): SerialLink;
    /** What to check when nothing answers at this address. */
    noReply(address: number): string;
  };
}

const SERIAL_7E1: SerialOptions = NAMUR_SERIAL;
const SERIAL_8N1: SerialOptions = { ...NAMUR_SERIAL, dataBits: 8, parity: 'none' };

export const NAMUR: Protocol = {
  id: 'namur',
  identifyCmd: 'IN_NAME',
  // NAMUR (9600 7E1) first, as both IKA manuals specify; 8N1 covers USB virtual COM ports
  // that ignore the requested framing.
  probes: [
    { label: '9600 7E1, CR LF', link: { options: SERIAL_7E1, lineEnd: '\r\n', protocol: 'namur' } },
    { label: '9600 7E1, blank CR LF', link: { options: SERIAL_7E1, lineEnd: ' \r \n', protocol: 'namur' } },
    { label: '9600 8N1, CR LF', link: { options: SERIAL_8N1, lineEnd: '\r\n', protocol: 'namur' } },
    { label: '9600 8N1, blank CR LF', link: { options: SERIAL_8N1, lineEnd: ' \r \n', protocol: 'namur' } },
  ],
  statusReplies: false,
  acked: false,
  caseSensitive: false,
  expectsReply: (cmd) => /^IN_/i.test(cmd.trim()),
  // IN_PV_4 / IN_SP_4 are answered "value 4": the channel at the end must match.
  replyFits: (cmd, reply) => {
    const m = /^IN_(?:PV|SP)_(\d+)$/i.exec(cmd.trim());
    if (!m) return !/^(OUT_|START_|STOP_|RESET)/i.test(reply.trim()); // an echoed write is never a reply
    const toks = reply.trim().split(/\s+/);
    return toks.length < 2 || !/^\d+$/.test(toks[toks.length - 1]) || Number(toks[toks.length - 1]) === Number(m[1]);
  },
  checkAck: () => {},
  benchCommands: ['IN_NAME', 'IN_PV_5', 'IN_PV_80', 'IN_PV_90', 'IN_SP_1', 'IN_SP_4', 'IN_SOFTWARE'],
  benchHint: 'Commands starting with IN_ wait for a reply; others are sent without one.',
};

export const ISMATEC: Protocol = {
  id: 'ismatec',
  // "#" is a pump-wide command; the address digit is required but ignored (manual p. 21).
  identifyCmd: '1#',
  probes: [{ label: '9600 8N1, CR (Ismatec)', link: { options: SERIAL_8N1, lineEnd: '\r', protocol: 'ismatec' } }],
  statusReplies: true,
  acked: true,
  caseSensitive: true,
  expectsReply: () => true,
  replyFits: () => true,
  checkAck: (cmd, reply) => {
    const r = (reply ?? '').trim();
    if (r === '#') throw new Error(`Pump refused "${cmd}"`);
    // "-" to a start means the channel settings can't be met (manual p. 22, ref 2.1).
    if (r === '-') throw new Error(`Pump can't run "${cmd}" with its current settings: flow is 0 or above what this tubing allows (send ${cmd[0]}xe in the bench terminal for the cause)`);
  },
  benchCommands: ['1#', '1~', '1xA', '1(', '1xM', '1xD', '1f', '1+', '1?', '1E', '1xe'],
  benchHint: 'Commands are case-sensitive and start with the channel number (1–4; pump-wide commands such as 1# ignore it). Every command gets a reply: * = done, # = refused, +/- = yes/no.',
};

const SERIAL_8E1: SerialOptions = { ...NAMUR_SERIAL, dataBits: 8, parity: 'even' };

export const MODBUS: Protocol = {
  id: 'modbus',
  // Modbus units have no name to ask for. Register 1001 exists on both Innofluid maps (direction on the
  // ST-HandyPump, tubing size on the LabV): any proper reply proves a pump is at that address.
  identifyCmd: 'R1001',
  // Not tried by Auto-detect: binary frames sent to an IKA unit are noise, and a Modbus unit cannot
  // say what it is. The user picks the model and the pump's address in Add device.
  probes: [],
  statusReplies: false,
  acked: true, // writes are echoed; the transport checks the echo and throws on an exception reply
  caseSensitive: false,
  expectsReply: () => true,
  replyFits: () => true, // address, function and CRC are checked by the transport
  checkAck: () => {},
  benchCommands: ['R1001', 'R1000', 'RF1002', 'R1008', 'RF1004', 'R1020'],
  benchHint: 'R1000 reads a register, RF1002 reads a float, W1000=1 writes a whole number, WF1002=58.8 writes a float. The pump address is added for you. Errors from the pump are shown in words.',
};

export const MODBUS_LINK = (address: number): SerialLink => ({ options: SERIAL_8E1, lineEnd: '', protocol: 'modbus', address });

MODBUS.bus = {
  min: 1,
  max: 32,
  label: 'Pump address on the RS-485 cable (Slave No. on the pump, 1–32)',
  link: MODBUS_LINK,
  noReply: (a) => `On the pump: RS485 selected, 9600 baud, Slave No. ${a}, communication ON, and the main screen showing. Then check A/B wiring (see the module's RS-485 guide).`,
};

/** Keyto 5A33 manual §3.2.2: OEM frames, 9600 8N1 (no parity, PDF p. 17). */
const SERIAL_8N1_KEYTO: SerialOptions = { ...NAMUR_SERIAL, dataBits: 8, parity: 'none' };

export const KEYTO_LINK = (address: number): SerialLink => ({ options: SERIAL_8N1_KEYTO, lineEnd: '', protocol: 'keyto', address });

/** "S96 3000" → status 96; an error code in the low 4 bits of the status refuses a write. */
const keytoStatus = (reply: string | null) => {
  const m = /^S(\d+)/.exec((reply ?? '').trim());
  return m ? Number(m[1]) : undefined;
};

export const KEYTO: Protocol = {
  id: 'keyto',
  // ?23 = firmware version (Table 45, p. 32–33): a query, so it moves nothing, and every pump answers it.
  identifyCmd: '?23',
  probes: [], // never auto-detected: the user picks the model and enters the DIP address
  statusReplies: false,
  acked: true, // every command is answered with a status byte
  caseSensitive: true, // Z and z, A and a, V and v are different commands
  expectsReply: () => true,
  replyFits: () => true, // checksum and host address are checked by the transport
  checkAck: (cmd, reply) => {
    const st = keytoStatus(reply);
    if (st === undefined) throw new Error(`Syringe pump sent no status for "${cmd}"`);
    const e = st & 0x0f;
    // An overload stays in every status until the pump is initialized again, so a reply to Terminate can
    // carry it: any status back means the stop was received.
    if (e && /^T/.test(cmd)) return;
    if (e) throw new Error(`Syringe pump refused "${cmd}": ${KEYTO_ERRORS[e] ?? 'unknown error'} (error ${e})`);
  },
  benchCommands: ['?23', 'Q', '?0', '?6', '?2', '?28', '?76'],
  benchHint: 'Type the pump\'s own command letters, case matters: ZR initializes (pushes the syringe out of the waste port), A1500R moves the plunger, B2R turns the valve to port 2, TR stops. Queries (?0, Q) need no R. Replies read S<status> <data>: S96 = idle, S64 = busy, low 4 bits = error code. The address and framing are added for you.',
  bus: {
    min: 1,
    max: 15,
    label: 'Pump address (address switch position 0–E on the pump = address 1–15; our SP30 has a rotary switch)',
    link: KEYTO_LINK,
    noReply: (a) => `Check: 24 V on DB15 pin 1 and ground on pins 9/10 (the pump's LED blinks when powered), RS-485 A to pin 11 and B to pin 12 (swap them if nothing answers), address switch at ${(a - 1).toString(16).toUpperCase()} for address ${a}, and 9600 baud. Power the pump off and on if another protocol was used since power-up (it locks to the first protocol it hears, manual p. 43).`,
  },
};

/** Table 6 (PDF p. 18–19), short form for refusals. */
const KEYTO_ERRORS: Record<number, string> = {
  1: 'initialization error', 2: 'invalid command', 3: 'invalid operand', 4: 'invalid command sequence',
  6: 'non-volatile memory error', 7: 'not initialized (switch Drive on first)', 9: 'plunger overload',
  10: 'valve overload', 11: 'plunger move not allowed (valve not on the syringe)', 12: 'internal error',
  15: 'busy: wait for the current move to finish',
};

export const PROTOCOLS: Protocol[] = [NAMUR, ISMATEC, MODBUS, KEYTO];

export function protocolOf(link?: SerialLink): Protocol {
  return link?.protocol === 'ismatec' ? ISMATEC : link?.protocol === 'modbus' ? MODBUS : link?.protocol === 'keyto' ? KEYTO : NAMUR;
}
