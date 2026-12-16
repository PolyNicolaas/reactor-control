import type { Protocol } from './protocol';

// Shared types. A driver DESCRIBES a device model; the shared core does the work.

export interface ReadingSpec {
  key: string;          // stable id, e.g. "speed"
  label: string;        // shown in the UI
  unit: string;         // "°C", "rpm", "Ncm"
  /** Read command, e.g. "IN_PV_4". Omit for a value the driver computes in derive(). */
  cmd?: string;
  chart?: boolean;      // plot on the live chart
  primary?: boolean;    // shown large in the panel
  /** Display decimals (default: 0 for rpm, 1 otherwise). */
  decimals?: number;
  /**
   * The device may not answer this reading until the user does something on the unit (e.g. the RET
   * balance needs its weighing key pressed). No reply is then normal: it is not logged as an error,
   * is retried every retryMs, and missingNote tells the user what to do.
   */
  optional?: {
    retryMs: number;
    missingNote: string;
    /** The device answers exactly 0 when the reading is unavailable (RET balance outside weighing mode). */
    zeroMeansMissing?: boolean;
  };
  /** Reading counts as settled when the last `count` values are within `span` of each other. */
  stable?: { span: number; count: number };
  /** Software tare: the app subtracts a stored offset and shows net values. */
  tareable?: boolean;
  /** Reading is only meaningful in some states (e.g. the RET balance needs heating and stirring off). */
  validWhen?: (s: DeviceSnapshot) => boolean;
  /** Shown instead of the value when validWhen is false. */
  invalidNote?: string;
  hidden?: boolean;     // recorded, but no tile in the panel
  everyN?: number;      // poll only every Nth cycle (slow-changing values)
  group?: string;       // panel section, e.g. a pump channel
  /**
   * The reading shows the unit is doing something (e.g. speed above 20 rpm = stirring). Crossing the
   * threshold either way is reported as a change (camera clip, event), whether the app or the
   * unit's own controls caused it.
   */
  activity?: {
    name: string;
    above: number;
    /** The switch that starts and stops this activity (lets the card warn before stopping something another module watches). */
    switchKey?: string;
  };
}

export interface SetpointSpec {
  key: string;          // e.g. "speed" or "temp"
  label: string;
  unit: string;
  cmd: string;          // write command; value is appended after a space
  readCmd?: string;     // read-back command, e.g. "IN_SP_4"
  /**
   * Kept by the app, never sent on its own: a value a switch or another setpoint's command uses (the syringe
   * pump's dose, dose rate and fill rate, sent together when Dose is switched on). Shown as set at once.
   */
  local?: boolean;
  /**
   * Not drawn as a row on the card: set some other way (the syringe pump's valve port, set by tapping the valve
   * picture). Still polled, recorded, and usable from methods and the bench terminal.
   */
  hidden?: boolean;
  /**
   * The unit changes this itself while it works (the syringe pump's valve turning during a dose): a new value read
   * back is not "changed on the unit" by a person, so it is neither logged as a change nor put in a program.
   */
  movesByItself?: boolean;
  /**
   * With `local`: how the unit is set up (the tubing fitted), not part of a reaction. Saved with the page, and
   * left out of programs made from a recording.
   */
  persist?: boolean;
  /** With `local`: the value it starts with. */
  initial?: number;
  /** Usual values, offered as suggestions in the box (any value in range is still accepted). */
  choices?: { value: number; label: string }[];
  /** With `local`: one line under the box. */
  hint?: string;
  min: number;
  max: number;
  step: number;
  decimals: number;
  tolerance: number;    // read-back within this counts as "confirmed"
  toleranceRel?: number; // ...or within this fraction of the value (devices that round to significant figures)
  actualKey?: string;   // the reading this setpoint drives (for status and charts)
  /** The switch that makes the unit act on this setpoint (speed -> motor). Enables the set-vs-actual line. */
  switchKey?: string;
  /** Actual within this of the set value counts as "at setpoint" (default: 2 °C, else max(5, 3 %)). */
  band?: number;
  /** Seconds the actual may take to start moving after a start or a change before it counts as "not following" (default 8). */
  graceS?: number;
  /**
   * A reading that caps this setpoint while it has a value: the unit's own "most it can do right now"
   * (e.g. the pump's maximum flow for the tubing fitted). Setpoints above it are refused with a clear message.
   */
  maxKey?: string;
  group?: string;
}

export interface SwitchSpec {
  /**
   * The unit ends this switch by itself when its job is done (the syringe pump's Dose). Turning off then is
   * logged as this text, not as a stop on the unit.
   */
  doneText?: string;
  key: string;          // e.g. "motor", "heater"
  label: string;
  on: string;           // e.g. "START_4"
  off: string;          // e.g. "STOP_4"
  confirmOn?: string;   // ask before switching on (e.g. heater)
  group?: string;
}

/** A user-adjustable number for a safety rule (e.g. how far the plate may run above the setpoint). */
export interface SafetySetting {
  key: string;          // unique within the module; saved per unit
  label: string;
  unit: string;
  default: number;
  min: number;
  max: number;
  step: number;
  hint?: string;
}

/**
 * What a rule says about the unit right now, shown live on the card.
 *   off      the user turned it off (a setting of 0)
 *   idle     nothing to watch right now (heater off, no probe, partner module not on the page)
 *   learning collecting data before it can judge (e.g. the steady plate–probe gap)
 *   ok       watching, nothing wrong
 *   near     watching, getting close to tripping (amber)
 *   trip     the unit must stop: the core switches the rule's switches off and locks them out
 */
export type RuleState = 'off' | 'idle' | 'learning' | 'ok' | 'near' | 'trip';
export interface RuleStatus {
  state: RuleState;
  /** One plain line with the live numbers, e.g. "Plate 112 °C · trips above 150 °C". */
  text: string;
}

/** One poll of a unit, kept as history for safety rules. */
export interface Sample {
  t: number;  // epoch ms
  values: Record<string, number | undefined>;
  setpoints: Record<string, number | undefined>;
  switches: Record<string, boolean>;
}

/** Read-only view of another module on the same page (rules can read it, never command it). */
export interface PeerView {
  id: string;
  label: string;
  model: string;
  displayName: string;
  provides: string[];
  /** Connected and answering polls. */
  live: boolean;
  snapshot: DeviceSnapshot;
  history: Sample[];
  /** True when one of its readings marked `activity: { name }` is above its threshold (e.g. "stirring"). */
  active(name: string): boolean;
}

export interface RuleContext {
  s: DeviceSnapshot;                 // this unit, latest poll
  history: Sample[];                 // this unit, oldest first, covering ModuleSafety.historyS
  set: Record<string, number>;       // this module's safety settings (defaults + the user's)
  mem: Record<string, unknown>;      // private memory of this rule, kept between polls
  now: number;                       // epoch ms
  /**
   * Units present that provide the rule's `withPeer` capability (empty for own rules). One that drops out
   * while the rule is watching (not `idle`) stays in the list with `live: false` until the rule is idle.
   */
  peers: PeerView[];
}

/**
 * A safety rule. It belongs to the module whose switch it turns off, so plugging in a module always
 * brings its rules. A rule may also watch other modules (`withPeer`): it is then engaged only while such a
 * unit is actually there (connected and answering, D77), and reads it through ctx.peers.
 *
 * Principles (see src/modules/README.md): act on readings, not on what the app thinks it switched on;
 * a rule may only add trips; explain itself in `why` and in every status line.
 */
export interface SafetyRule {
  key: string;
  label: string;
  /** Plain language: what goes wrong without this rule. Shown on the card. */
  why: string;
  /** Switch keys turned off on a trip and refused while tripped. */
  switches: string[];
  settings?: SafetySetting[];
  /** On unless the user turns it off. Set false for rules whose right setting depends on the run. */
  defaultOn?: boolean;
  /** Cannot be turned off (the static floor, e.g. the plate maximum). */
  required?: boolean;
  /**
   * Also run while the unit is not answering (normally rules run only on answered polls). For a rule about
   * missing replies itself, e.g. a pump's Run reading: its trip latches, and the stop is repeated every 5 s
   * until the unit answers and takes it.
   */
  whileSilent?: boolean;
  /** The function (card section) it belongs to; default: the function of the first switch it stops. */
  group?: string;
  /** Engaged only while a unit providing this capability is connected and answering, e.g. "stirrer". */
  withPeer?: string;
  /** The partner's activity this rule depends on (e.g. "stirring"); its switch gets a warning. */
  watchesActivity?: string;
  /** Shown on the partner's card under "Watched by". {settingKey} is replaced by the setting's value. */
  watchNote?: string;
  /**
   * What "Reset safety stop" does for this rule besides clearing the trip, for a trip that cannot
   * clear by itself (e.g. a volume limit: dispensed only grows). `note` is logged; `apply` changes the snapshot.
   */
  onReset?: { note: string; apply(s: DeviceSnapshot): void };
  evaluate(ctx: RuleContext): RuleStatus;
}

export interface ModuleSafety {
  /** Seconds of history the rules need. */
  historyS: number;
  rules: SafetyRule[];
  /** One summary line for the card header of the Safety section (optional). */
  summary?(s: DeviceSnapshot, set: Record<string, number>): string;
}

/** How a setpoint is being followed right now (see DeviceInstance.tracking). */
export interface Tracking {
  state: 'off' | 'ok' | 'moving' | 'stuck' | 'mismatch' | 'unknown';
  set?: number;       // the unit's set value (read back)
  intended?: number;  // the value last applied from this page
  actual?: number;
  text: string;
}

/**
 * A reference list shown under a caution icon on the card (e.g. solvent autoignition temperatures).
 * Items at or below reference() are flagged red, within nearBy above it amber.
 */
export interface CautionList {
  title: string;
  unit: string;
  intro: string;
  sources: string;
  items: { name: string; value: number; note?: string }[];
  nearBy: number;
  /** The function (card section) it is shown in. */
  group?: string;
  reference(s: DeviceSnapshot, set: Record<string, number>): { value: number; label: string };
  /** Offer a button per item to set a safety setting to (item value - margin), rounded down to 5. */
  cap?: { setting: string; margin: number; label(v: number): string };
}

/** Who made a change: a person (card, terminal), a program step, the unit itself (keypad, a job ending), a safety stop. */
export type ChangeSource = 'person' | 'program' | 'unit' | 'safety';

/**
 * One change to a unit, in a form a program can be built from (D73): which function, which setpoint, switch
 * or button, the new value, and who made it. Recorded with every recording (changes.csv).
 */
export interface ChangeRecord {
  t: number;
  deviceId: string;
  /** Function (card section) the setpoint, switch or button belongs to. */
  fn?: string;
  kind: 'setpoint' | 'switch' | 'action';
  key: string;
  /** Setpoint value; 1 / 0 for a switch; none for a button. */
  value?: number;
  source: ChangeSource;
  text: string;
}

export type DeviceStatus = 'Safety stop' | 'Idle' | 'Heating' | 'At temp' | 'Stirring' | 'Pumping' | 'Waiting' | 'Paused' | 'No reply' | 'Disconnected' | 'Connecting';

export interface DeviceSnapshot {
  values: Record<string, number | undefined>;      // reading key -> value (net, after tare)
  gross: Record<string, number | undefined>;       // tareable reading key -> value as the device reports it
  setpoints: Record<string, number | undefined>;   // setpoint key -> value read back from device
  switches: Record<string, boolean>;               // switch key -> last commanded state
}

/** One function of a unit: a section of its card and an address for methods. */
export interface FunctionGroup {
  key: string;      // stable: methods address it ("heating", "ch1")
  label: string;    // "Heating", "Ch 1"
  /**
   * Repeated channels of the same kind (pump channels): the user may rename them, and their names are
   * put in front of reading labels on the chart and in recordings ("Reagent A flow").
   */
  channel?: boolean;
  /**
   * What the function is, for programs (D74): a program's role ("heater", "reagentA") is filled by a function
   * of this kind on the page. hotplate, magnetic-stirrer, overhead-stirrer, balance, thermometer, pump-channel,
   * syringe-pump.
   */
  kind?: string;
  /** Part of another function for programs (the syringe pump's Purge and Syringe belong to its Dose role). */
  partOf?: string;
  /**
   * "Dose X mL at Y mL/min" in a program (D74). With `volume`, the unit doses the volume itself and ends the
   * switch by itself (a `doneText` switch); without it, the app runs the switch at `rate` and stops it when the
   * `counter` reading has risen by the volume (a program Hold then switches it off and on again).
   * `also`: setpoints a program's dose sets too, so that it is one dose (a repeat count left on the card).
   */
  dose?: { volume?: string; rate: string; switch: string; counter?: string; also?: Record<string, number> };
}

export interface DeviceDriver {
  model: string;                 // registry key, e.g. "eurostar60"
  displayName: string;
  kind: string;                  // short description, e.g. "Overhead stirrer"
  serial: SerialOptions;
  /** Line terminator for commands, as the manual specifies (default CR LF). */
  lineEnd?: string;
  identify(nameReply: string): boolean;   // matches the IN_NAME reply
  readings: ReadingSpec[];
  setpoints: SetpointSpec[];
  switches: SwitchSpec[];
  stopCommands: string[];        // what Stop all sends
  /** Show HOT on the card while this reading is at or above `above`, and "may be hot" after a disconnect. */
  hot?: { key: string; above: number };
  /** Reference lists under a caution icon on the card. */
  cautions?: CautionList[];
  /**
   * Capabilities this module brings to a page, e.g. ["stirrer", "overhead-stirrer"]. Other modules'
   * safety rules use them to find partners (`SafetyRule.withPeer`), so match on what a unit does,
   * not on its model name.
   */
  provides?: string[];
  /** The module's folder under src/modules/, e.g. "ret-control-visc" (links the card to its README). */
  source?: string;
  /** Safety rules (see SafetyRule). Every module has this section, even if it lists no rules. */
  safety?: ModuleSafety;
  releaseCommand?: string;       // sent when the device is removed (hand back to local control)
  watchdog?: { verified: boolean; arm(seconds: number): string };
  status(s: DeviceSnapshot): DeviceStatus;
  parse?(reply: string): number | undefined;
  /** Wire protocol; default NAMUR (IKA). */
  protocol?: Protocol;
  /** Sent once after identifying, before polling (e.g. enable per-channel addressing). */
  initCommands?: string[];
  /**
   * Build the write for a setpoint; default "<cmd> <value>". `ctx` gives the unit's safety settings and
   * what was last set from the page, for units whose commands are in other units than the card's
   * (the syringe pump: mL on the card, plunger increments on the wire, and the rate sent with every move).
   * May throw with a readable message.
   */
  formatSetpoint?(sp: SetpointSpec, value: number, ctx: SetpointContext): string;
  /** Turn a setpoint's read-back reply (parsed) into the card's unit; default: as read. */
  readSetpoint?(sp: SetpointSpec, raw: number, set: Record<string, number>): number;
  /**
   * Build a switch's command when it depends on settings (default: the spec's on/off strings). Several commands
   * are sent in order; if one fails, or a stop is pressed in between, the rest are not sent.
   */
  switchCommand?(sw: SwitchSpec, on: boolean, ctx: SetpointContext): string | string[];
  /** Called when a switch's command was accepted. May return setpoints that command changed on the unit. */
  switched?(sw: SwitchSpec, on: boolean, ctx: SetpointContext, now: number): Record<string, number> | void;
  /** Other local setpoints that follow from setting this one (tubing diameter → mL per turn). */
  localSet?(key: string, value: number): Record<string, number>;
  /**
   * A job the APP times because the unit cannot (the HandyPump's dose: it only knows start, stop and speed).
   * Returns the next thing to do and when; asked again after every poll, change and step, so it can follow
   * changes made meanwhile. One command per step: a stop pressed by a person always gets in between.
   */
  nextStep?(ctx: SetpointContext, now: number): JobStep | undefined;
  /**
   * Pictures drawn on the card in a function's section (by the UI's view registry, src/ui/views/).
   * The module only names the kind and the function; the view reads the snapshot and settings.
   */
  views?: { kind: 'rotaryValve' | 'peristalticHead'; group: string }[];
  /** One-off buttons on the card (Empty syringe, Zero counters): see ActionSpec. */
  actions?: ActionSpec[];
  /**
   * Runs after every poll: compute derived readings, reconcile state. May edit the snapshot.
   * `set` is this unit's safety settings (defaults + the user's), e.g. a pump's mL per revolution.
   */
  derive?(s: DeviceSnapshot, dtSeconds: number, set: Record<string, number>): void;
  /**
   * The unit's FUNCTIONS, in order (Heating, Stirring, Weighing; or pump channels). Each is one section of
   * the card holding its readings, setpoints, switches, safety rules and Watched by, and is what a method
   * addresses ("Hotplate › Heating › Temperature"). Specs join one with `group`; a safety rule joins the
   * function of the switch it stops unless it sets its own `group`.
   */
  groups?: FunctionGroup[];
  /** A simulated unit for testing without hardware. */
  simulate(): Transport;
}

/** One step of a job the app times (DeviceDriver.nextStep). */
export interface JobStep {
  /** When to do it, epoch ms (now or earlier = at once). */
  at: number;
  /** Sent to the unit; a step without one only changes the app's state. */
  command?: string;
  /** After the unit accepted the command. May return setpoints the command changed on the unit. */
  apply(s: DeviceSnapshot, now: number): Record<string, number> | void;
  /** Logged, e.g. "Dose 2 of 5 started". */
  log?: string;
}

/**
 * A button on the card for something done once, not switched on and off. It may send one command (built
 * from settings and what was set), change the snapshot (zero a counter the app keeps), or both.
 */
export interface ActionSpec {
  key: string;
  label: string;
  group?: string;
  /** Asked before it runs. */
  confirm?: string;
  /**
   * The command to send; may throw with a readable reason (then nothing happens). Several commands are sent in
   * order; a later one the unit refuses (still busy finishing the one before) is retried for up to 3 s.
   */
  command?(ctx: SetpointContext): string | string[];
  /** Shown on the card only while this is true (a Pause button only while a job runs). Default: always. */
  shownWhen?(s: DeviceSnapshot): boolean;
  /** A program Hold presses this to pause the job of that switch, and Resume the `resumes` one (D74). */
  pauses?: string;
  resumes?: string;
  /** Drawn as the card's main button: 'warn' (Pause) or 'go' (Resume). */
  primary?: 'warn' | 'go';
  /** What changes in the app (after the command, if any, was accepted). May return setpoints it changed on the unit. */
  apply?(s: DeviceSnapshot, ctx: SetpointContext): Record<string, number> | void;
  /** Logged, e.g. "Syringe emptied to waste". */
  logText: string;
  /** Refused while one of these switches is on (a running job). */
  blockedBy?: string[];
  /** Refused while a safety stop locks out this switch (an action that would move what the stop stopped). */
  lockedOutWith?: string;
}

export interface SetpointContext {
  /** This unit's safety settings (defaults + the user's). */
  set: Record<string, number>;
  /** Values last set from the page, by setpoint key. */
  intended: Record<string, number | undefined>;
  snapshot: DeviceSnapshot;
}

/** Serial settings that actually work for one unit (may differ from the driver default). */
export interface SerialLink {
  options: SerialOptions;
  lineEnd: string;
  protocol?: 'namur' | 'ismatec' | 'modbus' | 'syringe-oem'; // absent in pages saved before the pump was added = namur
  /** Bus protocols (Modbus 1–32, syringe pumps 1–15): the unit's address on the cable. Several units can share one port. */
  address?: number;
}

/** Something that carries command lines to a device: Web Serial or the simulator. */
export interface Transport {
  readonly kind: 'serial' | 'sim';
  open(): Promise<void>;
  close(): Promise<void>;
  /** The serial port it uses (absent for simulators). */
  readonly port?: SerialPort;
  /** Raw bytes of the last reply, as hex, for the bench terminal. */
  readonly lastRawHex?: string;
  /** Send one command. If expectReply, resolves with the reply line. */
  request(cmd: string, expectReply: boolean): Promise<string | null>;
  onDisconnect?: () => void;
  onLog?: (dir: 'tx' | 'rx' | 'info', text: string) => void;
  /** A reply did not belong to its command: drop whatever is still coming before the next one. */
  resync?(): void;
}

export const NAMUR_SERIAL: SerialOptions = {
  baudRate: 9600,
  dataBits: 7,
  parity: 'even',
  stopBits: 1,
  flowControl: 'none',
};

/** Default reply parser: first whitespace token that is a plain number ("25.3 1" -> 25.3). */
export function parseNumber(reply: string): number | undefined {
  for (const tok of reply.trim().split(/\s+/)) {
    if (/^[-+]?\d+(\.\d+)?$/.test(tok)) return Number(tok);
  }
  return undefined;
}
