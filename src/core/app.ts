import { DeviceInstance, type DeviceEvent } from './device';
import { Emitter } from './emitter';
import { isBusLink, portConflict, transportFor } from './serialTransport';
import { currentModel, drivers, getDriver } from '../modules';
import { detectDriver } from '../modules';
import { probeBus, probeName, recognises } from './probe';
import { CameraModule, type MediaOut } from '../camera/camera';
import { mediaStore } from '../camera/mediaStore';
import type { ChangeRecord, SerialLink, Transport } from './types';
import { defaultRunStore, loadRun, type RunStore } from './runStore';

export const DEVICE_COLORS = ['#2f7de1', '#e0742f', '#2fa66a', '#a64fd6', '#d23f6b', '#1f9fb0', '#b28a12', '#6d7a8a'];

export interface SavedDevice {
  id: string;
  model: string;
  label: string;
  color: string;
  sim: boolean;
  usbVendorId?: number;
  usbProductId?: number;
  limits?: Record<string, number | undefined>;
  link?: SerialLink;
  tares?: Record<string, number>;
  groupLabels?: Record<string, string>;
  /** Safety settings the user changed, by setting key. */
  safety?: Record<string, number>;
  /** Safety rules the user turned on or off, by rule key. */
  rulesOn?: Record<string, boolean>;
  /** Pages saved before 2026-10-26 (keys "plate.<setting>"); read once, then saved as `safety`. */
  interlocks?: Record<string, number>;
  /** Last hot-surface reading, so a reload with the unit unplugged still warns "may be hot". */
  lastHot?: { v: number; t: number };
  /** How the unit is set up (`persist` setpoints: tubing, flask side), by setpoint key. */
  kept?: Record<string, number>;
}

export interface SavedCamera {
  id: string;
  label: string;
  deviceId: string;
}

export interface PageConfig {
  name: string;
  devices: SavedDevice[];
  cameras?: SavedCamera[];
}

/** A camera file in a recording. The file itself is in IndexedDB (mediaStore) under `key`. */
export interface MediaItem {
  t: number;
  end?: number;
  cameraId: string;
  kind: MediaOut['kind'];
  file: string;          // path inside the download, e.g. "clips/camera-1_+000690.0s.webm"
  key: string;           // name in the media store: "<run start ms>/<file>", unique across recordings
  bytes: number;
  reason?: string;
}

export interface Column {
  key: string;          // "<deviceId>.<reading>" or "<deviceId>.sp.<setpoint>"
  deviceId: string;
  label: string;        // "Hotplate probe"
  unit: string;
  kind: 'actual' | 'setpoint' | 'switch' | 'gross';
}

export interface Row {
  t: number;            // epoch ms
  v: Record<string, number | undefined>;
}

export interface Note {
  t: number;
  text: string;
}

export interface Run {
  startedAt: number;
  endedAt?: number;
  /** Downloaded at least once (D73). */
  downloaded?: boolean;
  rows: Row[];
  events: DeviceEvent[];
  notes: Note[];
  /** Every change to a setpoint, switch or button, with who made it (D73). */
  changes: ChangeRecord[];
  columns: Column[];
  devices: { id: string; label: string; model: string; nameReply: string }[];
  media: MediaItem[];
}

const CONFIG_KEY = 'reactor-control.page';

/** Safety settings of a saved device, including the older "plate.<setting>" keys. */
export function savedSafety(s: SavedDevice): Record<string, number> | undefined {
  const out: Record<string, number> = { ...(s.safety ?? {}) };
  for (const [k, v] of Object.entries(s.interlocks ?? {})) out[k.replace(/^[^.]+\./, '')] ??= v;
  return Object.keys(out).length ? out : undefined;
}
/** Setup values of a saved device. Pages saved before D76 kept the HandyPump's mL per turn as a safety setting. */
export function savedKept(s: SavedDevice): Record<string, number> | undefined {
  const old = s.safety?.mlPerRev;
  return old !== undefined && s.kept?.mlPerRev === undefined ? { ...(s.kept ?? {}), mlPerRev: old } : s.kept;
}
const HISTORY_MS = 60 * 60 * 1000;
/** How often the recording is written to the browser's storage (D73). */
export const FLUSH_MS = 5000;

const headerOf = (run: Run) => ({ startedAt: run.startedAt, endedAt: run.endedAt, downloaded: run.downloaded, columns: run.columns, devices: run.devices, media: run.media });

/** App state: devices on the page, a 1 s sampler for chart and recording, the event log. */
export class App {
  readonly devices: DeviceInstance[] = [];
  readonly cameras: CameraModule[] = [];
  /** Media made while not recording (snapshots): handed to the UI to download straight away. */
  readonly looseMedia = new Emitter<{ cam: CameraModule; m: MediaOut }>();
  readonly changed = new Emitter<void>();
  readonly sampled = new Emitter<Row>();
  readonly logged = new Emitter<DeviceEvent>();
  /** Stop all was pressed (a running program stops too). */
  readonly stoppedAll = new Emitter<void>();
  history: Row[] = [];
  /** Saved devices whose port is not available yet (shown as "Reconnect" cards). */
  missing: SavedDevice[] = [];
  run?: Run;
  config: PageConfig = { name: 'Control page', devices: [], cameras: [] };

  /** Where recordings are kept as they are made (D73). */
  readonly store: RunStore;

  constructor(store: RunStore = defaultRunStore()) {
    this.store = store;
    setInterval(() => this.sample(), 1000);
    setInterval(() => void this.flush(), FLUSH_MS);
  }

  // ----- devices -----

  nextColor(): string {
    const used = new Set(this.devices.map((d) => d.color));
    return DEVICE_COLORS.find((c) => !used.has(c)) ?? DEVICE_COLORS[this.devices.length % DEVICE_COLORS.length];
  }

  newId(model: string): string {
    let i = 1;
    while (this.devices.some((d) => d.id === `${model}-${i}`)) i++;
    return `${model}-${i}`;
  }

  /** Create a device instance, connect it and add it to the page. */
  async addDevice(opts: { model: string; label: string; transport: Transport; id?: string; color?: string; limits?: SavedDevice['limits']; link?: SerialLink; tares?: Record<string, number>; groupLabels?: Record<string, string>; safety?: Record<string, number>; rulesOn?: Record<string, boolean>; lastHot?: { v: number; t: number }; kept?: Record<string, number> }): Promise<DeviceInstance> {
    const driver = getDriver(opts.model);
    const dev = new DeviceInstance(opts.id ?? this.newId(driver.model), driver, opts.label, opts.color ?? this.nextColor(), opts.transport);
    if (opts.limits) dev.limits = { ...opts.limits };
    dev.link = opts.link;
    if (opts.tares) dev.tares = { ...opts.tares };
    if (opts.safety) dev.safetySettings = { ...opts.safety };
    if (opts.rulesOn) dev.rulesOn = { ...opts.rulesOn };
    // Other modules on this page, for safety rules that watch a partner (SafetyRule.withPeer).
    dev.peers = () => this.devices;
    if (opts.lastHot) dev.lastHot = { ...opts.lastHot };
    if (opts.kept) dev.kept = opts.kept;
    dev.changed.on(() => this.saveSoon());
    if (opts.groupLabels) dev.groupLabels = { ...opts.groupLabels };
    dev.changed.on(() => this.changed.emit());
    // Changes the unit shows by itself (stirring started, keypad setpoint change) count as changes.
    dev.changes.on((text) => this.change(`${dev.label}: ${text}`));
    dev.acted.on((c) => this.run?.changes.push(c));
    dev.events.on((e) => {
      // Keep writes, errors and info; skip the once-a-second poll traffic and all replies.
      if (e.kind === 'rx' || (e.kind === 'tx' && dev.isPollCommand(e.text))) return;
      this.run?.events.push(e);
      this.logged.emit(e);
    });
    this.devices.push(dev);
    // Recording is always on (D73): it starts with the first unit on the page.
    if (!this.run) this.startRun(`Recording started: ${opts.label} added`);
    this.changed.emit();
    try {
      await dev.connect();
    } catch (e) {
      dev.log('error', `Connect failed: ${(e as Error).message}`);
    }
    this.save();
    if (this.run) this.refreshRunColumns();
    return dev;
  }

  forgetMissing(id: string): void {
    this.missing = this.missing.filter((m) => m.id !== id);
    this.save();
    this.changed.emit();
  }

  /** Reorder: the card order on the page is also the lane order in the chart. */
  moveDevice(dev: DeviceInstance, toIndex: number): void {
    const from = this.devices.indexOf(dev);
    if (from < 0) return;
    const to = Math.max(0, Math.min(this.devices.length - 1, toIndex));
    if (from === to) return;
    this.devices.splice(from, 1);
    this.devices.splice(to, 0, dev);
    this.save();
    this.changed.emit();
  }

  async removeDevice(dev: DeviceInstance): Promise<void> {
    await dev.disconnect(true);
    this.devices.splice(this.devices.indexOf(dev), 1);
    this.save();
    this.changed.emit();
  }

  /**
   * The device already using this port, if any (picking it again would cut that device off).
   * Modbus pumps on one RS-485 cable share a port; only the same address there is a conflict.
   */
  portOwner(port: SerialPort, link?: SerialLink): DeviceInstance | undefined {
    return this.devices.find((d) => d.connected && d.transport.port === port && portConflict(d.link, link));
  }

  /** Stops every connected unit. Returns the units where a stop command failed, and those not connected. */
  async stopAll(): Promise<{ failed: string[]; offline: string[] }> {
    const live = this.devices.filter((d) => d.connected);
    const res = await Promise.all(live.map(async (d) => ({ d, f: await d.stopAll() })));
    const failed = res.filter((r) => r.f.length).map((r) => `${r.d.label} (${r.f.join(', ')})`);
    const offline = this.devices.filter((d) => !d.connected).map((d) => d.label);
    this.stoppedAll.emit();
    this.note(`Stop all pressed${failed.length ? ` — FAILED on ${failed.join('; ')}` : ''}${offline.length ? ` — not connected: ${offline.join(', ')}` : ''}`);
    return { failed, offline };
  }

  // ----- cameras -----

  async addCamera(label: string, deviceId: string, id?: string): Promise<CameraModule> {
    let n = 1;
    while (!id && this.cameras.some((c) => c.id === `camera-${n}`)) n++;
    const cam = new CameraModule(id ?? `camera-${n}`, label, deviceId);
    cam.changed.on(() => this.changed.emit());
    cam.media.on((m) => void this.onMedia(cam, m));
    this.cameras.push(cam);
    await cam.start();
    if (this.run) {
      this.addRunCamera(cam);
      cam.startRecording();
    }
    this.save();
    this.changed.emit();
    return cam;
  }

  removeCamera(cam: CameraModule): void {
    cam.stop();
    this.cameras.splice(this.cameras.indexOf(cam), 1);
    this.save();
    this.changed.emit();
  }

  private addRunCamera(cam: CameraModule): void {
    if (this.run && !this.run.devices.some((d) => d.id === cam.id)) {
      this.run.devices.push({ id: cam.id, label: cam.label, model: 'camera', nameReply: cam.deviceLabel });
    }
  }

  private async onMedia(cam: CameraModule, m: MediaOut): Promise<void> {
    const run = this.run;
    if (!run) {
      this.looseMedia.emit({ cam, m });
      return;
    }
    const folder = { timelapse: 'timelapse', clip: 'clips', snapshot: 'snapshots' }[m.kind];
    // Time in the run; a clip can start before the run when a change started the recording.
    const secs = (m.t - run.startedAt) / 1000;
    const elapsed = `${secs < 0 ? '-' : '+'}${Math.abs(secs).toFixed(1).padStart(8, '0')}`;
    const file = `${folder}/${cam.id}_${elapsed}s.${m.ext}`;
    const key = `${run.startedAt}/${file}`;
    try {
      await mediaStore.put(key, m.blob);
    } catch (e) {
      this.logged.emit({ t: Date.now(), deviceId: cam.id, kind: 'error', text: `Could not store ${file}: ${(e as Error).message}` });
      return;
    }
    run.media.push({ t: m.t, end: m.end, cameraId: cam.id, kind: m.kind, file, key, bytes: m.blob.size, reason: m.reason });
    if (m.kind !== 'timelapse') {
      const e = { t: Date.now(), deviceId: cam.id, kind: 'info' as const, text: `${m.kind === 'clip' ? 'Clip' : 'Snapshot'} saved: ${file}${m.reason ? ` (${m.reason})` : ''}` };
      run.events.push(e);
      this.logged.emit(e);
    }
  }

  // ----- persistence of the page -----

  private saveTimer?: number;
  private lastTares = '';
  /**
   * Save when tares or the last hot-plate reading change (cheap check; changed fires every poll).
   * The hot reading is saved at most once a minute or per 5 °C, so MAY BE HOT survives a reload (§15).
   */
  private saveSoon(): void {
    const t = JSON.stringify(this.devices.map((d) => [d.tares, d.kept, d.lastHot ? [Math.round(d.lastHot.v / 5), Math.floor(d.lastHot.t / 60000)] : 0]));
    if (t === this.lastTares) return;
    this.lastTares = t;
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.save(), 300);
  }

  save(): void {
    if (this.restoring) return;
    this.config.devices = this.devices.map((d) => {
      const info = d.transport.port?.getInfo() ?? {};
      return {
        id: d.id,
        model: d.driver.model,
        label: d.label,
        color: d.color,
        sim: d.transport.kind === 'sim',
        usbVendorId: info.usbVendorId,
        usbProductId: info.usbProductId,
        limits: d.limits,
        link: d.link,
        tares: Object.keys(d.tares).length ? d.tares : undefined,
        groupLabels: Object.keys(d.groupLabels).length ? d.groupLabels : undefined,
        safety: Object.keys(d.safetySettings).length ? d.safetySettings : undefined,
        rulesOn: Object.keys(d.rulesOn).length ? d.rulesOn : undefined,
        lastHot: d.lastHot,
        kept: Object.keys(d.kept).length ? d.kept : undefined,
      };
    });
    this.config.devices.push(...this.missing);
    this.config.cameras = this.cameras.map((c) => ({ id: c.id, label: c.label, deviceId: c.deviceId }));
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config));
    } catch {
      /* storage blocked */
    }
  }

  loadSaved(): PageConfig | undefined {
    try {
      const s = localStorage.getItem(CONFIG_KEY);
      if (!s) return undefined;
      const cfg = JSON.parse(s) as PageConfig;
      // Pages saved before a model or protocol was renamed (D78): use today's names.
      for (const d of cfg.devices ?? []) {
        d.model = currentModel(d.model);
        const bus = drivers.find((x) => x.model === d.model && x.protocol?.bus)?.protocol;
        if (bus && d.link) d.link.protocol = bus.id;
      }
      return cfg;
    } catch {
      return undefined;
    }
  }

  /**
   * Restore the saved page. Simulated devices come back directly; real devices are matched to
   * ports this site was already granted (no click needed). Unmatched ones are returned so the UI
   * can offer "Reconnect".
   */
  /** True while restore() is re-adding saved units: a save then would drop the ones not yet back. */
  private restoring = false;

  async restore(): Promise<SavedDevice[]> {
    const cfg = this.loadSaved();
    if (!cfg) return [];
    this.restoring = true;
    try {
      return await this.restoreFrom(cfg);
    } finally {
      this.restoring = false;
      this.save();
    }
  }

  private async restoreFrom(cfg: NonNullable<ReturnType<App['loadSaved']>>): Promise<SavedDevice[]> {
    this.config.name = cfg.name;
    // Cameras: the browser remembers camera permission per site, so they come back without a click.
    for (const c of cfg.cameras ?? []) await this.addCamera(c.label, c.deviceId, c.id);
    const ports = 'serial' in navigator ? await navigator.serial.getPorts() : [];
    const usedPorts = new Set<SerialPort>();
    const missing: SavedDevice[] = [];
    this.missing = cfg.devices.filter((d) => !d.sim);
    for (const s of cfg.devices) {
      let transport: Transport | undefined;
      if (s.sim) {
        transport = getDriver(s.model).simulate();
      } else if (s.link && isBusLink(s.link)) {
        // Bus pumps (Modbus, syringe OEM) on one cable share a port and have no name: ask each candidate port
        // whether a pump answers at this card's address. The port may already be used by another pump's card.
        const candidates = ports.filter((p) => {
          const i = p.getInfo();
          return i.usbVendorId === s.usbVendorId && i.usbProductId === s.usbProductId && !this.portOwner(p, s.link);
        });
        for (const port of candidates) {
          try {
            await probeBus(port, s.link);
            transport = transportFor(port, s.link);
            break;
          } catch {
            /* nothing at that address on this port */
          }
        }
      } else {
        // Identical units share USB ids, so ask each candidate port for its name and only take
        // the one this device's driver recognises (otherwise a saved "stirrer" could grab the hotplate).
        const drv = getDriver(s.model);
        const candidates = ports.filter((p) => {
          const i = p.getInfo();
          // Skip ports a restored unit already holds (an RS-485 pump bus can share USB ids with an IKA cable).
          return !usedPorts.has(p) && !this.portOwner(p) && i.usbVendorId === s.usbVendorId && i.usbProductId === s.usbProductId;
        });
        for (const port of candidates) {
          try {
            const r = await probeName(port, undefined, s.link);
            // A blank-named unit is taken only if nothing else on that port identifies as another model.
            const other = [r.name, ...r.ids].map(detectDriver).find((x) => x && x !== drv);
            if (!recognises(drv.identify, r) && !(r.blankName && !other)) continue;
            usedPorts.add(port);
            s.link = r.link;
            transport = transportFor(port, r.link);
            break;
          } catch {
            /* no reply on this port: try the next */
          }
        }
      }
      if (transport) {
        this.missing = this.missing.filter((m) => m.id !== s.id);
        await this.addDevice({ model: s.model, label: s.label, transport, id: s.id, color: s.color, limits: s.limits, link: s.link, tares: s.tares, groupLabels: s.groupLabels, safety: savedSafety(s), rulesOn: s.rulesOn, lastHot: s.lastHot, kept: savedKept(s) });
      } else {
        missing.push(s);
      }
    }
    // Keep missing devices in the saved config until the user reconnects or forgets them (saved by restore()).
    this.missing = missing;
    this.changed.emit();
    return missing;
  }

  // ----- sampling, chart history, recording -----

  columns(): Column[] {
    const cols: Column[] = [];
    for (const d of this.devices) {
      const name = (spec: { label: string; group?: string }) => `${d.label} ${d.specLabel(spec).toLowerCase()}`;
      for (const r of d.driver.readings) {
        cols.push({ key: `${d.id}.${r.key}`, deviceId: d.id, label: `${name(r)}${r.tareable ? ' net' : ''}`, unit: r.unit, kind: 'actual' });
        if (r.tareable) {
          cols.push({ key: `${d.id}.gross.${r.key}`, deviceId: d.id, label: `${name(r)} gross`, unit: r.unit, kind: 'gross' });
          cols.push({ key: `${d.id}.tare.${r.key}`, deviceId: d.id, label: `${name(r)} tare`, unit: r.unit, kind: 'gross' });
        }
      }
      for (const sp of d.driver.setpoints) {
        cols.push({ key: `${d.id}.sp.${sp.key}`, deviceId: d.id, label: `${name(sp)} setpoint`, unit: sp.unit, kind: 'setpoint' });
      }
      for (const sw of d.driver.switches) {
        cols.push({ key: `${d.id}.sw.${sw.key}`, deviceId: d.id, label: `${name(sw)} on`, unit: '0/1', kind: 'switch' });
      }
    }
    return cols;
  }

  private sample(): void {
    const row: Row = { t: Date.now(), v: {} };
    for (const d of this.devices) {
      if (!d.connected) continue;
      // A reading outside its valid state (e.g. mass while heating) is recorded as blank.
      for (const [k, v] of Object.entries(d.snapshot.values)) row.v[`${d.id}.${k}`] = d.isValid(k) ? v : undefined;
      for (const [k, v] of Object.entries(d.snapshot.gross)) {
        row.v[`${d.id}.gross.${k}`] = d.isValid(k) ? v : undefined;
        row.v[`${d.id}.tare.${k}`] = d.tares[k] ?? 0;
      }
      for (const [k, v] of Object.entries(d.snapshot.setpoints)) row.v[`${d.id}.sp.${k}`] = v;
      for (const [k, v] of Object.entries(d.snapshot.switches)) row.v[`${d.id}.sw.${k}`] = v ? 1 : 0;
    }
    this.history.push(row);
    const cutoff = row.t - HISTORY_MS;
    while (this.history.length && this.history[0].t < cutoff) this.history.shift();
    this.run?.rows.push(row);
    this.sampled.emit(row);
  }

  /** The recording before the current one: kept (with its camera files) until the next new recording. */
  previous?: Run;

  /**
   * Start a recording. Always on (D73): the first unit on the page starts one, and "New recording" ends the
   * current one (kept as the previous recording) and starts the next. Older recordings are deleted.
   */
  startRun(why = 'Recording started'): void {
    this.run = { startedAt: Date.now(), rows: [], events: [], notes: [], changes: [], columns: [], devices: [], media: [] };
    this.flushed = { rows: 0, events: 0, notes: 0, changes: 0, seq: 0 };
    this.refreshRunColumns();
    void mediaStore.clearExcept(new Set((this.previous?.media ?? []).map((m) => m.key))).catch(() => {});
    void this.pruneStore().catch(() => {});
    for (const cam of this.cameras) {
      this.addRunCamera(cam);
      cam.startRecording();
    }
    this.note(why);
    this.changed.emit();
    void this.flush();
  }

  /** End the current recording (kept as the previous one) and start a new one. */
  async newRun(): Promise<void> {
    await this.stopRun();
    this.startRun('New recording started');
  }

  // ----- keeping the recording in the browser as it is made (D73) -----

  private flushed = { rows: 0, events: 0, notes: 0, changes: 0, seq: 0 };
  private flushing?: Promise<void>;
  /** When the recording was last written to the browser's storage, or the error that stopped it. */
  saved: { at?: number; error?: string } = {};

  /** Write what was added since the last save (one chunk) and the header. */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    const run = this.run;
    if (!run) return;
    this.flushing = (async () => {
      const f = this.flushed;
      const chunk = {
        startedAt: run.startedAt,
        seq: f.seq,
        rows: run.rows.slice(f.rows),
        events: run.events.slice(f.events),
        notes: run.notes.slice(f.notes),
        changes: run.changes.slice(f.changes),
      };
      try {
        if (chunk.rows.length || chunk.events.length || chunk.notes.length || chunk.changes.length) {
          await this.store.putChunk(chunk);
          if (this.run === run) this.flushed = { rows: f.rows + chunk.rows.length, events: f.events + chunk.events.length, notes: f.notes + chunk.notes.length, changes: f.changes + chunk.changes.length, seq: f.seq + 1 };
        }
        await this.store.putHeader(headerOf(run));
        this.saved = { at: Date.now() };
      } catch (e) {
        this.saved = { error: (e as Error).message };
      }
    })();
    try {
      await this.flushing;
    } finally {
      this.flushing = undefined;
    }
  }

  /** Delete every kept recording except the current and the previous one. */
  private async pruneStore(): Promise<void> {
    const keep = new Set([this.run?.startedAt, this.previous?.startedAt]);
    for (const h of await this.store.headers()) if (!keep.has(h.startedAt)) await this.store.remove(h.startedAt);
  }

  /**
   * After a reload: carry on with the recording that was open (a note marks the gap) and bring back the
   * previous one, so both can still be downloaded. Call before restore().
   */
  async resumeRecording(): Promise<boolean> {
    let headers;
    try {
      headers = (await this.store.headers()).sort((a, b) => b.startedAt - a.startedAt);
    } catch {
      return false;
    }
    const open = headers.find((h) => h.endedAt === undefined);
    const prev = headers.find((h) => h !== open && h.endedAt !== undefined);
    if (prev) this.previous = await loadRun(this.store, prev);
    if (!open) return false;
    const run = await loadRun(this.store, open);
    this.run = run;
    // The chart's last hour comes back too.
    this.history = run.rows.filter((r) => r.t > Date.now() - HISTORY_MS);
    this.flushed = { rows: run.rows.length, events: run.events.length, notes: run.notes.length, changes: run.changes.length, seq: (await this.store.chunks(run.startedAt)).length };
    const last = Math.max(run.rows.at(-1)?.t ?? run.startedAt, run.notes.at(-1)?.t ?? 0);
    this.note(`Page reloaded: recording continues (nothing recorded for ${Math.round((Date.now() - last) / 1000)} s)`);
    for (const cam of this.cameras) cam.startRecording();
    this.changed.emit();
    return true;
  }

  /** Mark a recording as downloaded (kept anyway until it is two recordings old). */
  markDownloaded(run: Run): void {
    run.downloaded = true;
    if (run !== this.run) void this.store.putHeader(headerOf(run)).catch(() => {});
    this.changed.emit();
  }

  private refreshRunColumns(): void {
    if (!this.run) return;
    const have = new Set(this.run.columns.map((c) => c.key));
    for (const c of this.columns()) if (!have.has(c.key)) this.run.columns.push(c);
    for (const d of this.devices) {
      if (!this.run.devices.some((x) => x.id === d.id)) {
        this.run.devices.push({ id: d.id, label: d.label, model: d.driver.model, nameReply: d.nameReply });
      }
    }
  }

  async stopRun(): Promise<Run | undefined> {
    const run = this.run;
    if (!run) return;
    this.note('Recording stopped');
    // Cameras finish the clip they are capturing before the run closes.
    await Promise.all(this.cameras.map((c) => c.stopRecording()));
    run.endedAt = Date.now();
    await this.flush();
    this.run = undefined;
    this.previous = run;
    this.changed.emit();
    return run;
  }

  /**
   * A change to the reactor: a setpoint or switch changed on a card, stirring started or stopped,
   * a setpoint changed on the unit. Logged as a note, and every camera saves a clip around it.
   * With a camera on the page and no recording running, the first change starts a recording,
   * so the clip (and the data) are never lost (DESIGN D31).
   */
  change(text: string): void {
    if (!this.run && this.cameras.some((c) => c.status === 'Live')) {
      this.startRun();
      this.note(`Recording started automatically by: ${text}`);
      this.autoStarted.emit(text);
    }
    this.note(text);
  }

  /** Fired when a change started a recording on its own (UI shows it). */
  readonly autoStarted = new Emitter<string>();

  note(text: string): void {
    const n = { t: Date.now(), text };
    this.run?.notes.push(n);
    this.logged.emit({ t: n.t, deviceId: '', kind: 'info', text: `Note: ${text}` });
    // Every change on the page arrives here as a note (setpoints, switches, Stop all, user notes):
    // each one gets a camera clip around it (DESIGN D25).
    if (this.run && !/^Recording (started|stopped)/.test(text)) for (const cam of this.cameras) cam.trigger(text);
  }

  get anyRunning(): boolean {
    return this.devices.some((d) => d.connected && d.running);
  }
}
