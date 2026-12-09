# Reactor Control — project design

**Living document.** It must describe the app as it is in `main` right now. Every change to the code updates this file in the same commit (see [Keeping this document current](#keeping-this-document-current)). Last reviewed: 2026-12-09 (D74: programs — step-table editor, runner with Hold, recording → program, files and a list in the browser; D73: recording always on and kept in the browser as it is made; every change recorded with who made it; D72: syringe pump Pause / Resume, Start over, a streamlined card; card buttons shown only when usable, hidden setpoints, local setpoints without a Set button; D71: syringe pump speed scale back to 3000 per stroke in N0, Speed check, Purged and Left on the card; D70: syringe pump on the maker's SP30-Sn manual: speed scale ×4, Z before N, position read with `?`; ST-HandyPump pins from its manual; D69: card buttons, Empty to waste and Zero counters; D68: syringe pump dose, purge and valve picture; page scales with the window; D66: stations use a classic VNC password so macOS Screen Sharing works; supersedes D40's no-password default; D67: Aiiboom SP30 syringe pump on the Keyto OEM protocol, bus units generalised from Modbus to any addressed protocol; set-vs-actual fixed for setpoints without read-back).

Related: [README](../README.md) (setup, development, code map) · [MODULES.md](MODULES.md) (supported devices) · [method-format.md](method-format.md) (method format 0.2, designed, not built) · [manuals/](manuals/README.md) (device notes)

**Contents:** [1 What it is](#1-what-it-is) · [2 How it is used](#2-how-it-is-used) · [3 What is recorded and saved](#3-what-is-recorded-and-saved) · [4 How it works](#4-how-it-works-short) · [5 Decisions](#5-decisions) · [6 Methods](#6-methods-designed-not-built) · [7 Reaction ID, Stop, package](#7-reaction-id-stop-and-the-package) · [8 ELN and Luma](#8-eln-and-luma-lab-connect-deferred--d17) · [9 Camera and video](#9-camera-and-video) · [10 Roadmap](#10-roadmap) · [11 Ideas](#11-ideas-and-improvements) · [12 Server, feedback, remote access](#12-department-server-and-feedback-planned--d20-d21-to-be-defined) · [13 Known limitations](#13-known-limitations) · [14 Open questions](#14-open-questions) · [15 Hotplate safety](#15-hotplate-safety-ret)

## 1. What it is

Reactor Control is a web page that runs lab reactor equipment — overhead stirrers, hotplates, pumps — from one screen, and records what happened. It runs in Chromium on a Raspberry Pi (or any computer) next to the equipment and talks to each unit over USB serial (Web Serial).

Today it is a static site on GitHub Pages with no server. The target (D20–D23) is a **station** model: named Pis that users reach by VNC, with the app and all records hosted on a department server inside NU's network, from where Luma Lab Connect files them into the electronic notebook.

The goal, in order of importance:

1. **Know exactly what happened** in every reaction: every setpoint, every change and who made it, every reading.
2. **Control it easily and flexibly**: change anything at any time, like the CombiFlash run screen.
3. **Repeat it**: turn what happened into a method that can be run again, adjusted live, and shared.
4. **File it**: hand a complete package for each reaction to the electronic notebook (ELN), linked by a reaction ID.

## 2. How it is used

### Today

1. Open https://polynicolaas.github.io/reactor-control/ in Chromium on the Pi (kiosk mode works).
2. **Add device** for each unit: pick its USB port once; the app asks the unit what it is and sets up the card. Simulated units are available for testing without hardware.
3. Each device card shows live readings, setpoints (with read-back from the unit) and on/off switches. Each function of a unit (Heating, Stirring, a pump channel…) is one row of its card; pump channels can be named ("Reagent A").
4. The live chart shows one lane per device on a shared time axis.
5. Recording runs by itself from the first unit on the page (D73). Run the reaction, add notes as you go ("added substrate"), and **Download recording** (one zip) at any time; **New recording** starts afresh and keeps the last one downloadable.
6. **STOP ALL** stops every unit at once.

### Planned (decided, not built)

The station workflow (D23):

1. Pick a named station (a Pi, e.g. `hephaestus`; names in §12 "Station names"), plug in the modules for this reaction (and the camera).
2. Connect to the Pi from your laptop with VNC; the app is already open in the browser.
3. Connect the modules in the app (Add device).
4. Enter or scan the **reaction ID** (a code linked to the ELN page) to start a reaction. Recording starts automatically and cannot be forgotten.
5. Run by hand, or load a method and adjust it live. Every change is recorded with its source.
6. **Stop** halts all units, then asks: **Resume** (restore the previous state, same reaction) or **Reaction complete**.
7. Throughout, data, metadata, photos and video are saved to the **host** automatically. On *Reaction complete* the host closes the **package** for the reaction (data, as-run method, photos, video), where Luma Lab Connect picks it up and files it in the ELN page.
8. Unplug everything. The station keeps nothing; the host has the how and the what.

## 3. What is recorded and saved

### Now

| What | Where | When / how long | Notes |
| --- | --- | --- | --- |
| Page setup: devices, names, colours, order, user limits, safety settings and rules turned on/off per module (D43, D45; pages saved before keep theirs), last hot-plate reading (D36; saved at least once a minute or per 5 °C, and when the tab closes), serial settings, pump channel names, balance tare | Browser storage (`reactor-control.page`) on that computer | Until changed or browser data is cleared | Restored on reload; real units reconnect to ports already allowed |
| Chart view: time range, hidden lanes/channels | Browser storage (`reactor-control.chart`) | Same | |
| **Programs** (D74): the program being edited (with which unit fills each role), and a list of saved programs (up to 50) | Browser storage (`reactor-control.program`, `reactor-control.programs`); `.reactor.json` files on *Download file* | Until changed or browser data is cleared | A run's steps, holds, skips, person confirmations (with recorded values) are notes in the recording; its changes are in `changes.csv` with source *program* |
| Last hour of samples (for the chart) | Memory | Lost on reload | |
| **Recording — samples**, 1 per second per device (download: one zip with `samples.csv`, `changes.csv`, `events.csv`, `media.csv` and the camera folders, at any time): every reading (actual), setpoint as read back from the unit, switch state (0/1); for the balance also gross and tare; pump flow (set rate while running) and dispensed (app estimate); syringe pump volume in the syringe, flow, added to flask, purged and sent to waste (from the plunger position), speed check (measured ÷ set), paused (0/1), valve port and status byte | Memory, and **written to browser storage (IndexedDB) every 5 s and when the tab is hidden or closed** (D73); `reactor-run_<date>.zip` on **Download recording** | **Always on**: starts with the first unit on the page; **a reload carries on with it** (a note marks the gap); *New recording* ends it and keeps it as the previous recording (downloadable) until the next one; older ones are deleted | Readings outside their valid state (balance while heating/stirring) are blank |
| **Recording — events**: every command sent except routine polling, connection info, errors, notes, tare actions, terminal commands, safety stops (rule and reason; also trigger a camera clip) and resets, safety rules turned on or off, safety setting changes (including "Cap plate at" from the solvent list), safety rules armed or disarmed as modules join or leave the page, Stop all with any unit whose stop failed or that was not connected, replies dropped because they did not belong to their command | Memory, then `reactor-run_<date>_events.csv` | Same | Changes are logged as commands; who made them is not yet recorded |
| **Recording — changes** (D73): every change to a setpoint, switch or card button, one line each: device, function, setpoint/switch/button, new value and **who made it** — *person* (card, terminal), *program*, *unit* (keypad, a job that ended by itself) or *safety* (a safety stop) | With the recording (`changes.csv`) | Same | What *Save as program* is built from |
| Event log on screen | Memory (last 300) | Lost on reload | |
| **Camera — time-lapse**: one 720p JPEG every 10 s per camera while recording | Browser IndexedDB, then in the recording zip (`timelapse/`) on **Download recording** | Until a new recording starts; the previous recording's files are kept until it is downloaded (D58) | |
| **Camera — clips**: WebM (VP8, 720p, 10 frames/s) from 60 s before to 60 s after every change: a setpoint or switch changed on a card, stirring starting or stopping (seen in the speed reading, so also when started on the unit), a setpoint changed on the unit or in the terminal, a pump channel stopping on the pump, Stop all, a note, **Mark**. Merged when changes are close, max 5 min. With a camera on the page, the first change **starts the recording by itself** (D31); the previous recording stays downloadable. A clip being captured when its camera is unplugged or removed is saved as far as it got | Browser IndexedDB, then `clips/` in the zip | Same | Each clip is listed in `media.csv` with the change that triggered it, and in the events |
| **Camera — snapshots** (button) | While recording: `snapshots/` in the zip; otherwise downloaded at once | Same | |
| Camera list (name, which camera) | Browser storage (`reactor-control.page`) | Until changed | Cameras restart on reload once the site has camera permission |

Not recorded today: reaction ID, station name, operator, the program file itself (only its name, steps and events are noted), device firmware versions. Nothing is uploaded anywhere yet.

### Planned

| What | Notes |
| --- | --- |
| Reaction session record (reaction ID) | Recording itself is now always on and survives reloads (D73); still to come: the reaction ID it belongs to. Recording starts with the reaction ID |
| ~~Source of every change~~ | Built (D73): `changes.csv` |
| Reaction package on *Reaction complete* | See [§7](#7-reaction-id-stop-and-the-package) |
| Device identity: model reply, firmware, serial where available | In the package manifest |
| Station name (which Pi) | In every record and the manifest; set once per Pi (the station setup script opens the app with `?station=<hostname>`, e.g. `?station=hephaestus`, since a browser cannot read the Pi's hostname; the app does not read it yet) |
| Time-lapse and change clips (720p), streamed to the host during the reaction | See [§9](#9-camera-and-video) |
| Everything above saved on the host as it happens, and kept there | D23; the Pi's browser storage is only a buffer for network drops |

## 4. How it works (short)

- **Modules describe devices; the core does the work (D42).** Each device type is a folder in `src/modules/<id>/`: `module.ts` (readings, setpoints, switches, stop commands, wire protocol, what it `provides`), `safety.ts` (its safety rules), `sim.ts`, tests and a README on how it is built. Cards, polling, chart, recording, Stop all and the safety engine are generic. A new device is a new folder; [`src/modules/README.md`](../src/modules/README.md) teaches how, with the existing modules as worked examples and `_template/` to copy.
- **Safety rules belong to modules and are shown live (D43, D45).** After every poll the core evaluates each of the module's rules that is on; each returns a state and one line with its numbers. The card's **Safety** section shows one row per rule — state (Active, Close, Tripped, Learning, Standby, Off), name, on/off toggle, live line — and, opened, its *why*, what it stops, what it watches and its settings, edited in place. A trip switches the rule's switches off, repeats it every 5 s while it lasts, locks them out until **Reset safety stop**, and is logged with a camera clip. A rule that throws trips (fails safe).
- **Cards are grouped by function (D47, D57).** A module splits its unit into functions (Heating, Stirring, Weighing, pump channels); each is one row of the card — name and switch · readings · setpoints · safety rules, cautions and Watched by — and is what a method role addresses. Devices come first on the page; the chart follows and folds.
- **Modules know about other modules (D44).** A module declares capabilities (`provides`: `stirrer`, `overhead-stirrer`, `hotplate`, `pump`…). A rule with `withPeer: <capability>` is armed only while a module providing it is on the page, and reads it read-only (latest values, history, activities, whether it answers); it never commands it, it stops its own unit. Rules arm and disarm as modules join or leave the page (logged), and a new module that declares a capability is covered by existing rules without changing them. The watched module's card lists them under **Watched by** and asks before a switch-off that would trip one (D46). One page = one reactor.
- **Protocols:** NAMUR for IKA (9600 7E1, CR LF, unacknowledged writes), Ismatec for the Reglo ICC (9600 8N1, CR, `*`/`#` acknowledgements) and Modbus RTU for the Innofluid pumps (9600 8E1, binary frames with CRC, D60) and the Keyto OEM protocol for the Aiiboom SP30 syringe pump (9600 8N1, STX…ETX frames with an XOR checksum and a sequence number, address 1–15 by DIP switch, `core/keyto.ts`, D67). Auto-detect tries NAMUR and Ismatec; bus units (Modbus, Keyto) have no name, so Add device asks for their model and address (the protocol's `bus` says the range and what to check when nothing answers).
- **Several units on one port (Modbus, D60).** Pumps on one RS-485 cable share one USB adapter: each card owns an address, and all cards on that port share one bus (`core/modbus.ts`: one frame on the wire at a time, port opened by the first card and closed by the last). Commands are short text (`R1000`, `WF1002=58.8`); the transport builds the frame, checks the reply's address, function, CRC and write echo, and turns exception codes into words. Two cards may use one port only at different addresses. After a timeout or a garbled reply the bus waits for a quiet line and drops what came late, and a read's byte count must match, so a late reply is never taken for the next register. A read error closes the port and tells every card on it; Reconnect opens it afresh. Reply timeout 300 ms (a reply takes ~10 ms at 9600 baud; the pumps' own response time is a bench check).
- **Several syringe pumps on one port (Keyto, D67)** work the same way (`core/keyto.ts`: one bus per port, an address per card). A command whose reply is lost or garbled is sent once more with the protocol's REPEAT bit and the same sequence number, which the pump answers without running it again, so a lost reply can never cause a double move. Modbus and Keyto units cannot share a cable (different serial settings and frames).
- **Setpoints in other units than the wire's (D67).** A module may convert: `formatSetpoint(sp, value, { set, intended, snapshot })` builds the write from the card's value and the unit's settings (the syringe pump: mL → plunger increments, with the rate sent in every move), `readSetpoint` converts the read-back, and `switchCommand(sw, on, set)` builds a switch's command from settings (the pump's initialization uses the waste port and a force for the syringe size). A setpoint with no read-back command (the pump's target volume) shows the value last applied as its set value on the card; mL values keep their decimals there. Setpoints can be `local` (kept by the app, sent inside another command: the syringe pump's dose and rates), switches can end by themselves with a `doneText` (a finished dose), and modules can ask for pictures on their card with `views` (registry in `src/ui/views/`: the rotary valve). One-off buttons are `actions` (D69); they can show only when usable, send several commands, and refuse while a safety stop locks a switch (D72). A `hidden` setpoint has no row on the card (D72).
- **A unit that stops answering is polled for one reading per poll** until it answers again (all modules, D61). Each unanswered command costs a full timeout, and on a shared cable that time would be taken from the units that do answer and from their safety rules. The readings not asked read as missing.
- **One command in flight per port**; polling and user commands share the queue.
- **Cameras are not serial devices.** They use the browser camera API (`getUserMedia`) and have their own card and code (`src/camera/`). Every change is logged as a note — changes made on the cards, and changes each unit shows by itself, found by polling (activity crossing a threshold, e.g. speed above 20 rpm = stirring; setpoints that changed without a write from the card). Each note while recording triggers a clip on every camera; with a camera present, a change starts the recording if none is running (D31). The encoder runs whenever a camera is live. Clips are encoded once (WebCodecs) into a rolling 60 s buffer, so a clip can start before the change (D28).
- **Simulators and tests:** every module has a simulated unit (usable from Add device; IKA modules share `shared/namurSim.ts` and describe only their physics) and tests in its own folder; every safety rule is tested on made-up timelines (`shared/testing.ts`) where it must trip and where it must not. Core tests are in `src/test/`. All run on every push (D27).
- **Safety in the app:** device ranges, per-setpoint user limits (an empty box is refused, never sent as 0), confirmation before heating or large temperature jumps, Stop all (says which units it could not stop, and leaves them shown as on), removing a unit stops it first and lists the rules on other units that stop watching it, pump channels marked off when the pump stops itself.
- **Replies stay in step (D58).** Replies carry no request id. After a timeout the port waits until the line is quiet and drops what came late; NAMUR replies must end in the channel they were asked for (`IN_PV_4` → `… 4`) and an echoed write is never taken as a reply. A unit that does not answer its identify command is not shown as connected.

### When a connection drops (D26)

| Link that drops | Today | Planned |
| --- | --- | --- |
| **VNC** (laptop ↔ Pi) | Nothing changes: the browser on the Pi keeps running the reaction and recording. Reconnect and carry on | Same. Closing the *browser* (not VNC) asks for confirmation |
| **Network** (Pi ↔ host) | Not applicable yet (no host) | Control and recording continue on the Pi. Data, events, photos and clips queue in browser storage; a banner shows "Host offline — saving on this station (N MB queued)"; uploads resume by themselves. *Reaction complete* waits until the queue is empty. The host notices a silent station (heartbeat) and can alert. If the Pi's storage runs low: data and events are never dropped; clips first, then every other time-lapse frame, and the record says so |
| **Module USB** (cable pulled, unit off) | The card shows *Disconnected* with **Reconnect**; the log says "Connection lost"; other units carry on; that unit's samples are blank until it is back | Same, plus a clear alarm and the gap marked in the record. **The unit itself keeps its last settings** unless it has a watchdog (below) |
| **The Pi** (power, crash, browser closed) | The recording in memory is lost (§13). Units keep running at their last settings | The record is in browser storage up to the last second and on the host up to the last upload. On restart the app reopens the reaction: "Reaction NV-012-045 interrupted at 10:42 — Resume or Reaction complete", and reconnects the units it knows |

**What the units do on their own when the Pi is gone** — the real safety question:
- RET control-visc: has a watchdog (`OUT_WD1@m`: heating and stirring off if no command for *m* seconds; `OUT_WD2@m`: fall back to safety temperature and speed). Documented, not yet used or bench-tested (roadmap item 9).
- EUROSTAR 60: no watchdog; keeps stirring.
- Reglo ICC: keeps pumping at the last rate. Mitigation idea: run doses in the pump's own Volume mode so the pump stops by itself after the set volume (§11).
- Whether a reaction may continue unattended after a Pi failure is a lab-policy question (§14).

## 5. Decisions

Newest last. Each has a date and a short reason. Change a decision by adding a new entry that supersedes it; do not delete old ones.

| # | Date | Decision | Why |
| --- | --- | --- | --- |
| D1 | 2026-10-21 | Browser app using Web Serial, static site on GitHub Pages, run in Chromium on the Raspberry Pi | No server to maintain; the Pi is the bench computer. May be wrapped as a standalone app later |
| D2 | 2026-10-21 | Modular from the start: units are added/removed on the control page; drivers describe devices | Setups change per reaction |
| D3 | 2026-10-21 | Record actuals **and** setpoints (as read back) and switch states; one chart lane per device | Need to see what the unit was told and what it did |
| D4 | 2026-10-21 | Renamed IKA Control App → **Reactor Control** (repo `reactor-control`) | Non-IKA devices are coming |
| D5 | 2026-10-21 | One folder of manuals per device, annotated in `notes.md` with page references; PDFs not committed | Manuals are copyrighted; the repo is public |
| D6 | 2026-10-22 | Maintained module list (`modules.json` → MODULES.md); manuals checked for new editions; periodic feature reviews for undocumented features | Keep drivers complete and current |
| D7 | 2026-10-22 | Pump: **Ismatec Reglo ICC**, 4 channels, 12 rollers, bought with tubing from **Fisher** | Independent channels, computer control over USB, chemically compatible tubing options |
| D8 | 2026-10-22 | The app sets pump flow (mL/min) and start/stop; tubing ID and rotation direction stay keypad settings | Direction errors could pull reactor contents back; to revisit (open question) |
| D9 | 2026-10-22 | Removing a unit from the page stops it before handing it back to local control | No unit left running unattended |
| D10 | 2026-10-22 | **Knowing what actually happened is the priority.** Methods are optional: a plan to start from, and something produced from the record afterwards | Most reactions will be adjusted by hand |
| D11 | 2026-10-22 | Change anything during a run, CombiFlash-style; every change is recorded with time and source | People adjust reactions on the fly |
| D12 | 2026-10-22 | Manual sessions can be saved as methods, re-imported and duplicated | Repeatability without writing methods first |
| D13 | 2026-10-22 | Methods name **roles** with required capabilities, not models; a setup check matches units to roles, fuzzy (e.g. EUROSTAR 100 for EUROSTAR 60) | Highly modular, substitutable equipment |
| D14 | 2026-10-22 | Every reaction has a **reaction ID**: a unique code linked to the ELN page | Data must land on the right notebook page |
| D15 | 2026-10-22 | **Stop** halts all units at once, then offers **Resume** or **Reaction complete** | Safety first; a stop is not always the end |
| D16 | 2026-10-22 | *Reaction complete* writes a package (reaction ID, as-run method from the time-stamped setpoints, actuals, events, photos) to a drop location for an orchestrator | Hands-off filing into the ELN |
| D17 | 2026-10-22 | ELN will be electronic; product not chosen. **ELN integration is deferred** — design hooks now, implement later. Likely orchestrator: **Luma Lab Connect** | Decide ELN first |
| D18 | 2026-10-22 | Add a camera to the Pi setup | Visual record of the reaction alongside the data |
| D19 | 2026-10-22 | This design document is living and is updated with every code change; decisions and improvement ideas are tracked here | Keep the design true to the code |
| D20 | 2026-10-22 | **Planned direction:** host the app on department hardware inside NU's network, with a small server of our own (§12). **Needs to be defined and implemented.** GitHub Pages stays the host until then | A server we control lets feedback become issues without a third-party relay, keeps reaction data and feedback inside NU, and enables server-side records, packages for Luma, and NU login |
| D21 | 2026-10-22 | In-app feedback (bugs, ideas, comments) is filed as issues automatically through our own server, not a third-party relay. Issues must not be public | Cleaner and private; feedback can contain reaction and lab details |
| D22 | 2026-10-22 | The server is built and shipped as **one container** (Docker/Podman), multi-architecture (ARM for the Pi, x86 for a server). It runs on whatever host the department provides — most likely a Linux VM with a container runtime — or on the Pi as the interim. Data, secrets, certificate and backups live on the host, not in the container | Small service; identical code on Pi and department server; simple updates and rollback; matches how university IT usually hosts services |
| D23 | 2026-10-22 | **Stations are ephemeral, named Pis reached by VNC.** Workflow: the Pi has a name; the user plugs in the modules for their reaction; connects to the Pi with VNC from their laptop; opens the app, connects the modules, runs the reaction. Data and metadata are saved automatically to the host (server) as the reaction runs and catalogued there; Luma Lab Connect picks the files up from the host and pushes them into the ELN. After the reaction everything can be unplugged: nothing needed is kept on the Pi | Easy for students and users to understand; any Pi serves any reaction; the record of how and what is never tied to one piece of hardware. Supersedes the Pi outbox as the main drop location (§7) once the server exists |
| D24 | 2026-10-22 | Video and photos stream to the host **during** the reaction, not at the end | An ephemeral Pi can be unplugged at any time and has little storage |
| D25 | 2026-10-22 | **Video is limited:** time-lapse plus clips around changes, both at 720p; no continuous video. These settings are fixed for now — users cannot change them (user-adjustable settings are a future idea, §11) | Keeps storage and upload small; the clips capture the moments that matter |
| D26 | 2026-10-22 | **A dropped connection never stops the record or the reaction.** Each link (VNC, host, module USB, the Pi itself) fails safe as described in §4 "When a connection drops"; nothing recorded is lost, gaps are marked | Stations are ephemeral and networked; failures must be expected |
| D27 | 2026-10-22 | Every driver has a simulator and tests; pushes to `main` run the tests before deploying | Changes to shared code must not silently break a device; the pump can be developed before it arrives |
| D28 | 2026-10-22 | Camera module built on the browser camera API (not Web Serial): time-lapse by grabbing frames, clips by encoding once with WebCodecs into a rolling buffer and writing WebM; media kept in browser storage (IndexedDB) and downloaded with the recording until the host exists | Works with any UVC webcam in Chromium, no extra software on the Pi; one encoder keeps the Pi load low; IndexedDB keeps large files out of memory |
| D29 | 2026-10-22 | **RET balance:** mass shown in whole grams; the app tares in software (net = gross − stored tare, all three recorded); mass is blank while heating or stirring and until the weighing key (G) is pressed and the reading settles (the RET answers exactly 0.0 outside weighing mode, so 0 counts as "not weighing"; an empty plate therefore shows the prompt too); Tare only when settled | The RET has no remote tare or weighing start, weighs only with heating and stirring off, and reports whole grams (manual p. 25, 35; bench 2026-10-22) |
| D30 | 2026-10-22 | A unit that answers with correct framing but a **blank stored name** (all 0xFF) is treated as a working unit: it connects when its model is picked in Add device; after a reload it is reattached to the port no other model claims | Our RET's stored name is erased (`IN_NAME` → `ff`×7, `IN_TYPE` → `1`); refusing it would block a working unit. `OUT_NAME IKARET` may restore the name (untested) |
| D31 | 2026-10-22 | **Any change triggers the camera**: setpoint or switch changes on the cards, stirring starting or stopping (from the speed reading, so also from the unit's own controls), setpoints changed on the unit, pump channels stopping on the pump, Stop all and notes. With a camera on the page and nothing recording, the first change starts the recording automatically; the clip still covers the 60 s before it | Changes made at the hood must be captured even if nobody pressed Start recording; first step toward always-on recording (D14) |
| D32 | 2026-10-26 | **RET plate/probe interlock** (software). After every poll the app checks: plate above an absolute maximum (default 250 °C); plate more than *N* °C above the temperature setpoint (default 50) while not cooling; plate ≥ 40 °C above the probe for 5 min while the probe rises < 1 °C and is below setpoint. Any rule sends `STOP_1` (whatever the app thinks the heater state is, so keypad heating is covered), latches, repeats `STOP_1` every 5 s while the condition lasts, and refuses Heater on until the user resets on the card; reset is refused while a rule still holds. All four numbers are per unit in Limits and saved with the page. Trips and resets are logged as changes (camera clip). Generic `interlocks` on the driver, so other units can get their own | With the PT100 plugged in the RET heats the plate until the probe reaches setpoint; a probe left out of the medium sends the plate to the unit's safety limit (up to 380 °C) and can burn someone. Not cooling, so lowering the setpoint over a hot plate does not trip; the probe check catches a stray probe long before setpoint + 50 at high setpoints. It only works while the page is open and the unit answers, so the unit's own safety-limit setting stays the backstop (§13) |
| D33 | 2026-10-26 | **Set vs actual on every setpoint** with a driving switch: the line under each setpoint shows "Set X · actual Y" and its state: on target ✓, rising/falling, off, **unit set value differs from what you applied** (e.g. EUROSTAR comes back from Motor off with no speed), or **on but not following** after a grace time (8 s; 90 s for temperature). The last two turn red and make the setpoint's button (Apply, now **Set**, D55) flash. The app does not resend setpoints by itself | After Motor off/on the EUROSTAR does not run until the speed is applied again (user report 2026-10-26); the user wants that explicit step kept but made obvious, for every setting |
| D34 | 2026-10-26 | RET interlock: default "max plate above setpoint" lowered from 50 °C to **30 °C** (supersedes that default in D32). Units with their own value in Limits keep it | User choice: trip earlier when the probe is out of the medium. Big flasks or oil baths that need a hotter plate raise it per unit |
| D35 | 2026-10-26 | **Dynamic interlock rules on top of the static ones** (see §15): probe response scaled to the plate–probe gap (replaces the fixed 1 °C / 5 min check of D32), probe drop, probe lost, learned steady gap. **A dynamic rule may only add trips, never loosen a static one**; the learned gap only ever goes down for a given setpoint | Watching the plate against the probe catches a lifted probe, a probe in warm air, boiling dry and a lost stir bar long before setpoint + 30. Keeping the static rules as a floor means a wrong guess in a dynamic rule can only cause a false trip, never a missed one |
| D36 | 2026-10-26 | **HOT state**: a RET card shows HOT from 50 °C plate, whether heating or not, during and after a run; after a disconnect or reload it shows MAY BE HOT with the last reading and time for up to 1 h | The plate stays hot long after the heater is off; burns happen after the run |
| D37 | 2026-10-26 | **Solvent autoignition list** under a ⚠ on the RET card, not an automatic cap: rows at or below what the plate may reach now (the larger of the plate cut-off and the plate) are red, within 50 °C amber; each row offers "Cap plate at" (autoignition − 20 °C, after a confirm). The scientist decides | No method metadata yet to know which solvents are present; the list makes the hazard visible and the adjustment one click. Values are the lowest of several sources, which differ by tens of degrees |
| D38 | 2026-10-26 | **Stations are named after mythical smiths and forges**, not numbers (list and rules in §12 "Station names"). The name is the Pi's hostname, the VNC address (`hephaestus.local`) and the station name in every record. Supersedes the `RC-03` example | Easier to remember and say aloud than `reactor-01` ("it's on Brokkr"), and fits equipment that heats and stirs |
| D39 | 2026-10-26 | **One setup script per station** (`scripts/setup-station.sh`): on a fresh Raspberry Pi OS (desktop, 64-bit) it sets the station name, optional Wi-Fi (including enterprise/eduroam), desktop autologin, VNC, no screen blanking, `dialout`, a forced display for headless VNC, and a Chromium window that opens the app with `?station=<name>` once the network is up and reopens if closed. After the first working station, clone its SD card and only change the name | Stations are ephemeral and interchangeable (D23); a new or replaced Pi should be one command away from ready |
| D40 | 2026-10-26 | **VNC needs no password for now.** The setup script turns off wayvnc authentication (`enable_auth=false`); the Pi desktop already logs in by itself, so a user goes straight from `<station>.local` to the app. `VNC_AUTH=on` keeps the Pi user's login. Supersedes "a password per Pi" in §12 | Nobody has to know or share a login while stations are being set up. Accepted risks, to deal with later: anyone who can reach a Pi on the network can control its units, including heaters; the connection is unencrypted; the record cannot say who was connected; some VNC viewers warn or refuse. Options to revisit: restrict VNC to the lab subnet (firewall or a lab network from IT), a shared password saved in each viewer, or the server dashboard with NU login (§12) |
| D41 | 2026-10-26 | **Every station has the same admin account, user `admin`**, set in Raspberry Pi Imager when the card is flashed. It is used for SSH, `sudo` and the setup script, not by people running reactions (the desktop logs in by itself, VNC has no password, D40). **The password is never written in this repository** (it is public); the lab keeps it | One login to remember for whoever maintains the stations. A password in a public repo would let anyone who reaches a Pi on the network log in over SSH with full control |
| D42 | 2026-10-26 | **Each device type is a self-contained module folder** (`src/modules/<id>/`: `module.ts` in nine fixed sections, `safety.ts`, `sim.ts`, tests, README on how it is built and why), with a guide (`src/modules/README.md`) and a compiling, tested `_template/`. The IKA simulator is split into a shared NAMUR base and per-module physics. Supersedes the `src/devices/` layout | Modules should teach the next person how to write one: everything about a device in one place, the same shape every time, with the reasons written down |
| D43 | 2026-10-26 | **Safety rules are part of each module and visible on every card.** The single RET interlock (D32, D35) becomes seven named rules in `ret-control-visc/safety.ts`; every rule shows its live state and numbers and its *why* in a Safety section on the card; settings are grouped by rule in Limits; "Interlock" is now "Safety stop" (status, banner, log). Rule thresholds and defaults unchanged. Saved settings carry over | The person at the hood should see what guards the unit and how close it is to stopping, not only the trip; a rule explained on the card also teaches |
| D44 | 2026-10-26 | **Rules can watch other modules by capability** (`provides` / `withPeer`), armed only while such a module is on the page. New rules: RET *Overhead stirring* (heater off if the overhead stirrer stops or stops answering while heating, 5 s; heating before it ever stirred only warns), Reglo *Dose only while stirring* (all channels off after 5 s with nothing stirring; any `stirrer` counts), Reglo per-channel *volume limit* (off by default), EUROSTAR *torque limit* (off by default) | Hazards cross units (heating or dosing an unstirred flask), but each rule still lives with the switch it turns off, so plugging a module in brings its rules. Matching on capability, not model, covers modules written later |
| D45 | 2026-10-26 | **Each safety rule is a row on the card with an on/off toggle, its settings and a named state**: Active, Close, Tripped, Learning, Standby, Off. Opening the row shows why, what it Stops, what it Watches and its settings, edited in place (logged). Floor rules are always on (`required`: RET *Plate maximum*, *Plate above setpoint*); rules whose right setting depends on the run start off (`defaultOn: false`: EUROSTAR torque, pump volume limits, now 30 Ncm / 10 mL when turned on). "0 = off" settings are gone; safety settings left the Limits dialog. A tripped rule must be reset before it can be turned off. Supersedes the settings placement of D43 | The person at the hood should see, and control, each rule in one place; a toggle is clearer than a magic 0 |
| D46 | 2026-10-26 | **Watched by**: a module's card lists the rules on other units of the page that depend on it, with their state and what they will do (`watchNote`, e.g. "Stopping stirring for 5 s while the hotplate heats turns its heater off"). Switching off a switch that drives a watched activity (`activity.switchKey`, `watchesActivity`) asks for confirmation while such a rule is Active | Cross-module rules must not surprise the person at the other unit: stopping the stirrer to check something should not silently stop the heating |
| D47 | 2026-10-26 | **Each card is grouped by function** (RET: Heating, Stirring, Weighing; EUROSTAR: Stirring, Temperature; Reglo: Ch 1–4 and All channels). A function's section holds its readings, setpoint with set-vs-actual, on/off switch, its safety rules, caution lists and Watched by. Modules declare functions (`groups`) and put every spec in one; a rule joins the function of the switch it stops. The card header keeps the name, status, HOT and a safety chip (worst rule state). The page shows the devices first and the chart after them, foldable. Only channel-type functions (pump channels) are renamable and prefix labels on the chart and in recordings, so CSV columns are unchanged | Everything about stirring belongs together; the old layout scattered one function across readings, setpoint and switch columns. Functions are also what methods address (method-format.md "Roles are filled by functions"), and where a running method's lane will show |
| D48 | 2026-10-26 | **"Program" is renamed "method"** everywhere (docs, file format `reactor-method/0.1`, `examples/methods/`, notebook package `reactor_method`); one execution of a method is a **run** | "Method" is what chemists already call a saved sequence of conditions on HPLC/CombiFlash systems; "protocol" is taken by the serial protocol in the code |
| D49 | 2026-10-26 | **Method control variables are documented, not built**: ramp by rate, on-unit ramps, constant torque, feed on temperature, stability/torque/volume/mass gates, per-method limits, unit-side backstops (EUROSTAR torque limit `OUT_SP_5`, pump Volume mode). Catalogue and open questions in [method-format.md](method-format.md#control-variables-to-decide-2026-10-26); revisit when methods are built | Decide them with the method engine and bench data, not ahead of it |
| D50 | 2026-10-27 | **Method editor: curves on top of a step table** (prototype D). The table is the method; the curves are drawn from it and edit it. Chosen over lanes, a plain step list and free-drawn profiles. Details and the five run decisions: [method-format.md](method-format.md#editor-and-run-decisions-2026-10-27) | Curves are what people understand at a glance; the table states exactly what happens and when to go on |
| D51 | 2026-10-27 | **Hold** freezes the step's clock and pauses dosing; heating and stirring keep their values | Planned volumes stay exact and a held run is safe; switching heat or stirring off changes the chemistry (that is Stop) |
| D52 | 2026-10-27 | **A change by hand lasts until the method next speaks about that function** (set, ramp, off, dose, or a dose completing); the plan redraws, "Back to method" cancels it | Nothing silently undone, and a change in one step does not leak into unrelated later steps |
| D53 | 2026-10-27 | **Every change is a step boundary**; timed events are written by splitting steps (Split / Merge ↓). No absolute-time events | One clock that follows the reaction's state; absolute times fire whatever the reaction is doing |
| D54 | 2026-10-27 | **Dose X mL at Y mL/min**: the step goes on when the volume is in (app's count now; the pump's own Volume mode after a bench test). **Time axis** = planned length + 25 %, growing by 25 % only when passed | Exact volumes whatever interrupts the dose; edit and run views line up and rarely rescale |
| D55 | 2026-10-27 | **Streamlined device cards**: cards are narrow columns side by side (≥ 340 px each); functions stack inside a card as compact blocks with a divider; values are one row of numbers with small labels (no tiles); each setpoint is one line (label · value · unit · **Set**) with set-vs-actual under it; on/off functions are **switches** that show ON (green track, green-tinted, the section gets a green edge) or OFF (grey) — locked ones get a red dashed border; safety rule toggles show ON/OFF in the track. Supersedes the wide card layout of D47 (the grouping by function stays) | User feedback: cards too wide and roomy, on/off state hard to see |
| D56 | 2026-10-27 | **Method file format 0.2 is step-based** (`steps` with `do` per role and one `goOnWhen`), replacing the 0.1 draft's per-role `lanes` joined by gates and separate `prompts`. Example in `examples/methods/`; the 0.1 example is kept for reference | Follows the chosen editor (D50) and "every change is a step boundary" (D53): the file reads like the table, one list instead of parallel lanes |
| D57 | 2026-10-28 | **Each function is a row**: cards are full width, one under the other; inside a card each function (Heating, Stirring, Weighing, each pump channel) is one row with four aligned columns — name and on/off switch · live values · setpoints with set-vs-actual · safety rules, cautions and *Watched by*. Below 1100 px the safety column moves under values and setpoints; on a phone the row stacks. Supersedes D55's narrow side-by-side columns (the compact values, one-line setpoints and switches of D55 stay) | User feedback: a row per function reads cleaner, and rows line up across devices |
| D58 | 2026-10-28 | **Bug review fixes.** (a) Serial replies are checked against their command and the line is drained after a timeout, so a late reply or an echo can no longer shift every reading by one; (b) one poll loop per unit, also after Reconnect; a unit that fails to identify shows Disconnected; (c) a stop or safety stop that fails leaves the switch shown as on and is reported (Stop all names the unit); (d) RET rule **Plate reading** (required): heater off when the plate reading is lost for 10 s with the heater on; a failed setpoint read no longer resets *Steady gap* or blinds *Probe drop*; *Steady gap* learns at any poll rate; (e) EUROSTAR *Torque limit* and Reglo *Dose only while stirring* act on readings (speed, pump running) so keypad starts count; (f) resetting a Reglo *volume limit* trip sets that channel's Dispensed back to 0 (`onReset`); (g) a new recording keeps the previous recording's camera files until it is downloaded; (h) an empty setpoint or safety-setting box is refused, not read as 0 | A review of the code found each of these could hide a hazard or lose data: a shifted reply can feed a wrong value to a safety rule, a lost plate reading made rules 1–2 idle, keypad starts slipped past rules that read only the app's switches (principle 1), and a volume trip could never be reset |
| D59 | 2026-10-28 | **Reglo ICC reviewed against the whole manual before the bench.** Each channel's flow setpoint is capped by the pump's own "max flow with current settings" (`n?`, new `maxKey` on setpoints) instead of a fixed 35 mL/min; direction (`nxD`) is read and recorded; the pump's keys are not locked (`1B` is not used). Event messages stay off until the bench shows how they interleave with replies. The bench plan, questions and possible features (pump-side dispensed volume `n:`, per-channel events, Volume mode, calibration) are in `docs/manuals/reglo-icc/notes.md` | The manual's tubing chart is for 8 rollers and ours has 12, so 35 mL/min was too high a cap; a reversed channel pulls from the flask; `1B` may disable the only stop key at the pump. Whether `1E` covers the whole pump decides whether the app can trust "stopped" (§14) |
| D60 | 2026-11-06 | **Innofluid pumps: 2 × ST-HandyPump (HandyPump01) and 1 × LabV1-III (EasyPump III), on one RS-485 cable with Modbus RTU**, as a demo alongside the Reglo ICC. New core transport `core/modbus.ts` (several cards share one port, each with its address); two modules, `innofluid-st-handypump` (speed in rpm; Flow = rpm × *mL per revolution*, a setting on its volume limit, default 1.22 = largest tubing so Dispensed reads high) and `innofluid-labv1` (flow in mL/min; set to Transferring mode on connect, rule *Transfer mode*); shared rules *Run reading* (required), *Volume limit*, *Dose only while stirring*. `derive()` now receives the unit's safety settings, and the time since the last poll the unit **answered** (a gap without replies is no longer skipped). The pump's Dispensed errs high, never low: a failed rate read uses the last rate, time is counted while the pump runs now or ran at the previous poll, across reply gaps; a "stopped" reply turns the switch off only on two polls in a row while the card has it on. An independent review before merging found and fixed: a stop counter that could switch off a pump that had just started, a dead bus after a read error, late replies taken as the next register, Dispensed counting low on failed reads and reply gaps, the IKA restore probing a port the pump bus holds, and a close/open race. Built and tested against simulators that answer real frames; the wiring and adapter guide is `src/modules/shared/innofluid/RS485-ADAPTER.md` | Pumps ordered from Elexan (quote 2611051v1, 3–4 weeks), so the modules are ready when they arrive. Modbus over RS-485 instead of Innofluid's RS-232 character protocol: echoed writes, error codes, and up to 32 pumps on one cable — which gives the daisy-chained single-head pumps wanted for stacking channels. Both models share the bus settings, so mixed models can share one cable |
| D61 | 2026-11-06 | **Whole-app tests of the pump cable, and two fixes they found.** `src/test/rs485Cable.ts` simulates the RS-485 wire (replies paced at 9600 baud, collisions and short inter-frame gaps recorded, unplug, noise, corrupted and late replies); `innofluid-bus.test.ts` runs the real App with three pumps on it (polling, trips, Stop all, removing cards, unplugging, a saved page restored, a pump missing on restore); `modbus.property.test.ts` throws thousands of random commands, replies and bit flips at the codec. Found: (1) a pump that stops answering held the shared cable for a full timeout on every one of its reads, so the pumps still answering — and their rules — were polled about once a second instead of every 100 ms in the test; now a silent unit is asked one reading per poll (all modules) and the Modbus timeout is 300 ms, not 500. (2) *Run reading* could not trip when the pump went silent altogether, because rules ran only on answered polls; rules can now opt in with `whileSilent` | The case the rule exists for must be able to trip it; a dead unit must not slow the safety of the ones beside it on the same cable |
| D66 | 2026-12-09 | **Stations use a classic 8-character VNC password so the Mac's built-in Screen Sharing works.** The setup script's default is now `VNC_AUTH=mac`: it installs [pi-wayvnc-macos](https://github.com/AndrianBdn/pi-wayvnc-macos) (newer wayvnc builds under `/opt`, stock wayvnc untouched, removable with `pi-wayvnc-macos-disable`), which turns on classic VNC authentication with a random password per station. The script prints it once; `sudo pi-wayvnc-macos-show-password` shows it again. The password goes in the lab's station log, **never in this repository**. Needs Raspberry Pi OS trixie, 64-bit; on anything else the script falls back to `off`. `VNC_AUTH=off` (D40) and `VNC_AUTH=on` (Pi login) remain. Supersedes D40's no-password default. (D62–D65 are drafted in `claude/status.md` and not yet in this file.) | The lab connects from Macs and wants the native viewer, which can't use wayvnc's usual sign-in (RSA-AES) or connect with no password. A password also closes D40's open door to anyone on the network. Accepted: classic VNC auth is weak (DES, 8 characters) and the session is still unencrypted, so it is for the trusted lab network only (or through `ssh -L 5900:localhost:5900 admin@<station>.local`); a third-party package now sits in the VNC path, pinned to a version (`MACVNC_VERSION`) |
| D67 | 2026-12-09 | **Aiiboom SP30-S6-01 syringe pump** (30 mm, 6-port ceramic shear valve, P/N 806010005) as module `aiiboom-sp30`, run on the **Keyto 5A33 manual** because Aiiboom publishes none (user's choice; facts and bench questions in `docs/manuals/aiiboom-sp30/notes.md`). **OEM protocol, not DT**: checksummed frames, and a lost reply is resent with the REPEAT bit so the pump cannot move twice (new core transport `core/keyto.ts`). Card: *Drive* (on = initialize `N0Z<force>,0,<waste>R` after a confirmation, off = terminate `TR`), *Syringe volume* (a plunger position in mL, `A`), *Rate* (mL/min ↔ increments/s, sent with every move because initializing resets the pump's speed to a fast default), *Valve port* (`B<n>`). Flow and *Added to flask* come from the plunger position. Rules: *Ports and syringe* (required; holds syringe size, flask and waste ports; trips if the waste port is the flask port, since initializing empties the syringe through it), *Pump error* (required; overloads become a safety stop once), *Status reading* (required, runs while silent), *Max rate into flask* (on, 5 mL/min), *Volume limit* (off), *Dose only while stirring*. Core: bus units generalised from Modbus to any protocol with a `bus` (address range, link, no-reply hint); setpoint and switch conversion hooks (§4). Resolves the §14 question about the SP30-S6-01 | Ordered as part of the pump demo; to be bench-tested with the Innofluid pumps. A syringe pump is position-based, so the module has to speak in volumes and positions rather than a speed that runs until stopped; the dangerous moments are an initialization into the flask, a push into a blocked line, and dosing too fast or too much |
| D68 | 2026-12-09 | **Syringe pump: Dose and Purge as jobs the pump runs itself; a live valve picture; no guessed configuration; the page scales with the window.** (1) *Dose* (mL, dose rate, fill rate) and *Purge* (mL, at the fill rate, to the waste port) are switches: each sends ONE command string with the pump's loop commands (`g…G<n>`, p. 30) — fill from the reagent port, pause 200 ms (`M`), push to the flask (dose) or waste (purge) port, repeated, then a part stroke — and turns itself off when the pump is idle again ("Dose finished", new `doneText` on switches). `G0` (loop forever) is never sent. Both need Drive on and an empty syringe, and exclude each other and manual moves. (2) The values they use are *local setpoints* (new `local` flag): kept by the app, shown as "Set to …", sent only inside the job. The single *Rate* setpoint is gone: manual moves draw at the fill rate and push at the dose rate. (3) New *Reagent port* setting (default 2); *Ports and syringe* also refuses reagent = flask. (4) **Syringe size starts at 0 = not set**: the pump cannot report its (hand-fitted, glass) syringe, so nothing moves and no volume is shown until the user enters it; the default 5 mL made every volume 10× wrong with the 500 µL syringe on the bench. Rate and volume limits are explained as reaction choices, and the rate rule shows the pump's range for the syringe. (5) Modules can ask for pictures on their card (`views`, registry in `src/ui/views/`); the first is a rotary valve: ports on an arc like the SP30 head, roles (flask/reagent/waste), the open path, a flow arrow, the job's route, the syringe's fill; tap a port to turn the valve. (6) The page scales with the window: the chart was drawn at the load width and held every section at least that wide, so narrower windows scrolled sideways; sections now shrink (`min-width: 0`) and the chart redraws; card rows stack below 900 px. Checked in Chrome at 1920–400 px | Bench (2026-12-09): the user asked for dose rate and dose, a purge to prime the lines and syringe, a picture of the valve, and a page that follows the window; the card's 5 mL / 5 mL/min / 5 mL numbers had nothing to do with the pump. One command per job means a dose is not at the mercy of the Pi's timing, and a lost link cannot leave the valve on the flask halfway through a refill |
| D69 | 2026-12-09 | **Card buttons (actions) and two for the syringe pump: *Empty to waste* and *Zero counters*.** New `actions` on a driver: a one-off button in a function's header that may send one command and/or change the app's own values, refused while a named switch is on (`DeviceInstance.runAction`). *Empty to waste* sends `B<waste>M1500V<fill>A0R` — the 1.5 s pause after the valve turns is longer than a poll, so the push is seen on the waste port (a push seen across a valve turn is counted as into the flask, erring high). *Zero counters* sets Dosed and Added to flask to 0. Also fixed: drawing back in through the flask port was counted as added to flask on every poll; the "refill after a missed end of stroke" rule now applies only right after a push on the flask port | Bench (2026-12-09): a purge was refused because the syringe was not empty and there was no simple way to empty it or reset the counters. The counting bug was found by the new test |
| D70 | 2026-12-09 | **The SP30 syringe pump follows the maker's own manual** (Aiiboom "SP30-Sn Series Manual" V1.0 2026.08 and their FlowPro app's pump profile, sent 2026-12-09; neither published, so neither is in the repository: hashes in `docs/manuals/aiiboom-sp30/notes.md`). Supersedes D67's choice of the Keyto 5A33 manual as the source, which stays cited only where the SP30 manual is silent. Three corrections: (1) **speed**: V counts **12,000 pulses per full stroke** (p. 22; measured by the maker), not the 3000 position increments, so V = mL/min ÷ 60 × 12000 ÷ syringe mL; every rate ran 4× too slow before, and a syringe's range is now 0.025–30 × its size per minute (0.0125–15 mL/min on 0.5 mL). (2) **Drive on sends `Z<f>,0,<waste>N0R`**: the SP30 refuses N before it is initialized (FlowPro bench note), D67 sent `N0Z…`. (3) **Plunger position is polled with `?`** (p. 21): `?0` is not a report command on the SP30 and read 96 on our emptied pump, which blocked a Purge ("syringe still holds 0.016 mL"). Also: error 8 (valve command failed) is a *Pump error* stop like the overloads, error 15 reads "command overflow"; the simulator moves at V/4 increments/s, refuses N before Z and refuses `?0`. ST-HandyPump: the maker's user manual gives RS-485 on pins 5 (A+) and 4 (B−) of the 15-pin connector, the address set on the knob, and confirms the "Standard MODBUS" sheet is this pump's map; no code change | Bench (2026-12-09): the purge refusal, then the maker sent its manual and app. The speed error is on the dangerous side for timing (a dose took 4× longer than set) and harmless for rate limits (the real rate was lower than shown); the position query error made the app think the syringe was never empty |
| D71 | 2026-12-09 | **Syringe pump: V counts 3000 per stroke in N0 again; a Speed check on the card; purge progress.** Supersedes D70's speed scale. With D70's 12,000 pulses per stroke the pump ran "way faster than expected" on the bench (about 4×, the size of the change). The maker measured 12,000 in N2 (FlowPro's note says its earlier timings, made before the pump accepted N2, differed), and the app runs N0, so in N0 V is taken as increments per second again; the manual's "unchanged between the two modes" (p. 22) is not followed. To make any wrong scale visible at once, the card shows **Speed check** = the plunger's measured speed ÷ the rate V stands for (median of three clean polls while it moves; ×1.00 = right). The *Max rate into flask* rule already trips on the measured flow, so an over-fast push into the flask stops whatever the scale. **Purge** now shows *Purged* and *Left* (mL pushed out of the waste port since Purge was switched on), counted like *Added to flask* (new hidden *Sent to waste*) | Bench (2026-12-09): the user could not see how much had been purged, and the dose ran faster than set. A reading that compares measured and set speed would have caught D70 on the first move |
| D72 | 2026-12-09 | **Syringe pump: Pause and Resume, Start over, a streamlined card.** (1) *Pause* (dose or purge) sends `TR`; the job stays open (its switch stays on, status *Paused*) and manual fixes are allowed — valve, plunger, Empty to waste — but no new job. *Resume* rebuilds the rest from the state at that moment: the syringe's contents go out of the job's port first (at most *Left*), then fresh strokes; *Left* errs low, so a resumed dose may come out slightly short, never over. (2) *Start over* stops the pump, initializes it again (empties to waste), ends any job or pause and zeroes Dosed, Added to flask and Purged; dose, rates and purge volume are kept. It is refused while a safety stop locks out the drive, so it cannot be used to get round one. (3) The card has three sections (Dose, Purge, Syringe and valve): the valve picture sits with the syringe and drive; the valve port has no row (tap the picture); buttons appear only when usable; values the app keeps are taken as typed, without a Set button or a "Set to" line. Core: actions get `shownWhen`, `primary`, `lockedOutWith` and several commands in order (a later one refused as busy is retried for 3 s); setpoints get `hidden`; device status gains *Paused*. Checked in Chrome at 1280 and 600 px | Bench (2026-12-09): the user wanted to pause a dose to fix something and carry on, a single way to get back to a clean state after a stop, and a less busy card. A pause that rebuilds from the measured state (not a halted command string) still works when the fix changes the syringe or valve |
| D73 | 2026-12-09 | **Recording is always on and kept in the browser as it is made; every change is recorded with who made it.** A recording starts with the first unit on the page and is written to IndexedDB every 5 s and when the tab is hidden or closed (`core/runStore.ts`: a header plus chunks of what was added). A reload carries on with the same recording (a note says how long nothing was recorded) and brings the chart's last hour back. *Start/Stop recording* is replaced by *New recording*, which ends the current recording and keeps it as the previous one; the current and the previous recording can be downloaded at any time, always as one zip; older recordings are deleted when a new one starts (the camera-file rule, D58). Every change to a setpoint, switch or card button is a `ChangeRecord` (device, function, key, value, and source: *person*, *program*, *unit* or *safety*), in `changes.csv`. Supersedes D31's auto-start (a recording is now always running when a unit is on the page) | User (2026-12-09): everything that happens with the pump and the hotplate must be logged so it can be played back as a program. The old recording was lost on a reload and had to be started by hand; programs need changes in a form that says what was changed and by whom, not command text |
| D74 | 2026-12-09 | **Programs, first version: a step table, a runner, and recordings turned into programs.** Builds the method design (D50–D56, format 0.2) without the curves yet (user's choice: step table first). A **Program card** on the page: roles (each filled by one function of a unit on the page, matched by the function's new `kind`; the setup check shows ✓/⚠/✗ per role and Start is blocked by ✗), a table with one row per step and one column per role, and a step editor (Keep / Set / Ramp to / Switch on / Switch off / Dose a volume / Press a button per role; go on after a time, at a reading, when a person confirms with values to record, or when the step's jobs are done). The **runner** (`core/programRunner.ts`) makes every change through the same calls as the cards (all safety rules apply; every change is recorded with source *program*), ramps a setpoint every 5 s over a timed step, **Hold** freezes the step clock and pauses doses (the syringe pump's Pause, a peristaltic pump off), Resume, Skip step, Stop program (onAbort: pumps off by default), and holds by itself on a safety stop or a unit dropping off; Stop all stops it; a change by hand to a ramped setpoint ends that ramp. **From this / previous recording** (`core/recordingToProgram.ts`) turns the recording's changes (D73) into steps: changes within 3 s are one step, each step goes on after the time until the next change, or "when its jobs are done" when a job (a syringe dose, a purge) ended by itself first, then a Wait step for the rest; values the app only keeps (dose, rates) join the step that uses them; safety stops are listed in the description, not replayed; a person's notes name the steps; the roles are filled with the same units. Programs are kept as `.reactor.json` files (open, download) and in a list in this browser; the program being edited survives a reload. Format additions to 0.2: a role's step entry may be `"on"`, or `{ set: {key: value}, ramp, from, on: true|switch, off: true|switch, press: button, dose, rate }`; `"done"` as go-on (the old `"dose"` still reads). Modules declare per function `kind`, `partOf` (the syringe pump's Purge and Syringe belong to its role) and `dose` (unit-metered: `volume`; app-metered: `counter`); actions may say which job they `pauses`/`resumes`; setpoints the unit moves by itself (`movesByItself`: the valve) are not logged as changes made on the unit. Not yet: curves, live edits of a running program, Back to method, timeouts on waits, per-method limits, the reaction ID | User (2026-12-09): everything that happens with the pump and the hotplate must be recorded so it can be played back as a program, and programs must be possible from scratch. Answers: step table first, a recording becomes editable steps (not an exact replay), recording always on (D73) |

## 6. Methods (programs: first version built, D74)

Full design: [method-format.md](method-format.md). Summary:

- **Editor (D50):** curves on top of a step table; the table is the method, the curves are drawn from it, and both edit it. Prototype: board D on the *Method editor concepts* canvas (tested in a browser, restyled to match the cards, D55).
- **File (format 0.2, D56):** `.reactor.json` with roles (by capability), limits, and `steps`: in each step every role keeps, sets, ramps, turns off or doses, and the step goes on after a time, at a reading, when a person confirms, or when its dose is in. Replaces the 0.1 lane-based draft.
- **Running (D51–D54):** Hold freezes the step's clock and pauses dosing; a change by hand lasts until the method next speaks about that function; timed events are step splits; doses are exact volumes; the time axis is the plan + 25 %.
- **Built (D74):** the Program card — roles matched by function kind, a step table and step editor, the runner (Hold, Resume, Skip, Stop, person prompts, ramps, doses, holds on a safety stop), recordings turned into programs, `.reactor.json` files and a list in the browser. Not yet: curves above the table, editing a running program, Back to method, wait timeouts, per-method limits.
- **D10 still holds:** the record is primary; build order starts with the record and package.

## 7. Reaction ID, Stop and the package

**Reaction ID**
- Entered or scanned (a USB barcode/QR scanner types like a keyboard) when a reaction starts; shown in the top bar throughout; stamped into every file.
- Format: not decided — depends on the ELN. Working assumption: `<initials>-<notebook>-<page>`, e.g. `NV-012-045`, plus an optional suffix for repeats. The app will validate against a configurable pattern.

**Stop** (D15)
1. Halts every unit immediately (as STOP ALL does today).
2. Dialog: **Resume** — restores the setpoints and switches from before the stop and continues the same record (heater needs a confirmation); **Reaction complete** — closes the record and builds the package.

**Package** — one folder per reaction, e.g. `NV-012-045_2026-10-22_0914/`:

| File | Contents |
| --- | --- |
| `manifest.json` | Reaction ID, operator, start/end, status, units (model, firmware, roles), app version, file list with checksums |
| `method.reactor.json` | As-run method built from the time-stamped setpoints and switches |
| `actuals.csv` | Samples, as in today's samples CSV |
| `events.csv` | Every change with its source, notes, errors |
| `run.json` | The complete record (machine-readable) |
| `chart.png` | The run at a glance |
| `media/` | Time-lapse frames and change clips (720p), named by time in the run; full video may stay on the host with a link (§9) |

**Drop location** (to decide with the orchestrator):
- **With the server (D23, the target):** the host writes packages to its packages folder as the reaction runs and finalises them on *Reaction complete*; the Luma agent on the host watches that folder. The Pi only buffers.
- Before the server exists: an **outbox folder on the Pi** (e.g. `~/reactor-outbox`), chosen once in the browser (File System Access API). The app writes files, then `manifest.json`, then a `READY` marker, so a watcher never picks up a half-written package.
- Alternatives: POST to an orchestrator on the Pi (`http://localhost`); zip download as a fallback.

## 8. ELN and Luma Lab Connect (deferred — D17)

What we know (public Dotmatics material, 2026-10-22):
- Luma Lab Connect uploads files automatically from Windows or Linux machines or S3 buckets, parses them with built-in or custom data models (JSON and CSV sources are supported), and can link results to ELN experiments.
- Not confirmed: how its Linux agent watches folders, how results are matched to an experiment (ID in the file name? in the content?), and which ELNs it writes to.

How our design fits: packages are self-describing folders (`manifest.json` + CSV/JSON) carrying the reaction ID, written to an outbox folder on a Linux machine. Before the department server exists that is the Pi; afterwards it is the server's packages folder (§12, Deployment). A Lab Connect agent runs on that host — not inside our container — and watches the folder (or the folder is synced to S3); a custom data model would map `manifest.json` → experiment and `actuals.csv` → data.

To decide later: which ELN; the reaction ID format the ELN generates; whether the app can look up/validate an ID against the ELN; whether Lab Connect needs a specific folder layout or file naming; whether packages must also carry a human-readable report (PDF/HTML).

## 9. Camera and video

Decided to add a camera (D18); model not chosen (options: USB webcams such as the Logitech C920 class or Arducam UVC cameras). The camera is treated like a module: plugged into the station Pi for the reaction and connected in the app.

**Built (trial, D28, D31):** **Add camera** on the control page; the card shows the live view, resolution, counts, and the measured encode rate; **Snapshot**, **Mark (save clip)** and, where the camera supports it, **Lock focus & exposure**. While recording it makes the time-lapse and change clips described below and they download with the recording as one zip. Not built yet: streaming to the host (needs the server), live tile for remote viewers. Notes and tests: [manuals/usb-camera/notes.md](manuals/usb-camera/notes.md).

**What the station model (D23, D24) means for video**

- **Stream to the host during the reaction.** The Pi is ephemeral and has a small SD card, so video and photos are uploaded in short chunks (a few seconds each) as they are recorded. If the network drops, chunks wait in browser storage and catch up. If the Pi is unplugged early, the host has everything up to the last chunk. *Reaction complete* shows "upload finished" before the station can be torn down.
- **Recording happens on the Pi, not over VNC.** The browser records the camera directly; VNC only shows you a preview, which may look laggy, but the recording is unaffected.
- **Record less, keep what matters** (D25; sizes to confirm on our hardware; users cannot change these settings for now):

| Mode | Default | Approx. size | Use |
| --- | --- | --- | --- |
| Time-lapse: one 720p photo every 10 s | Always on, fixed | ~0.1 GB per hour | Whole-reaction overview, aligned with the chart |
| Event clips at 720p: keep a rolling ~60 s buffer; save it plus the next ~60 s at every settings change, note, prompt, Stop, or a "mark" button | Always on, fixed | Small, per event | "What did it look like when I added the reagent?" |
| Continuous video | Not offered (D25) | ~0.5–1 GB per hour at 720p | Reconsider later if fast events need it |

- **Pi load.** The Pi's browser encodes video in software while VNC also encodes the screen; a Pi 5 should manage 720p at 10–15 frames/s, a Pi 4 less. To test on the actual station before picking defaults.
- **Synchronised with the data.** Every photo and video chunk carries its time in the reaction; the planned run view can show the frame at any point on the chart.
- **Into the ELN as summary + link.** Large video should not be pushed into the ELN. The package carries the time-lapse, event clips' thumbnails and a contact sheet; full video stays on the host and the ELN entry links to it. Needs a **retention policy** on the host (e.g. keep full video N days unless the reaction is flagged) and storage sized for it.
- **People in frame.** A camera in a lab can record people. Aim at the apparatus, and check NU/department policy on recording in labs (signage, consent, who can see video).
- The Pi's ribbon-cable camera module is harder to use from a browser (it needs a bridge); USB cameras are the default.

## 10. Roadmap

**Where we left off (2026-10-28):** the app has modules with live safety rules, full-width cards with one row per function and on/off switches (D42–D47, D55, D57). Methods are fully designed and prototyped (D50–D56) but not in the app. **Next:** build the method editor and run engine from board D into the app (item 5), after or alongside the reaction record (items 1–2).

1. **Reaction session**: reaction ID, always-on record in IndexedDB, source on every change, two-stage Stop (Resume / Reaction complete).
2. **Package and outbox**: as-run method from setpoints, outbox folder writer, zip fallback.
3. **Camera**: ~~live view, 720p time-lapse and change clips (D25), download with the recording~~ built as a trial (D28). Next: test on the station Pi with VNC and pick the camera; upload to the host comes with item 7.
4. **Feedback box** with local queue and configurable send address (§12); works local-only until a server exists.
5. **Method editor and run view** as prototyped in D (D50–D54): ~~step table, run engine with hold, dose by volume, setup check with role matching~~ built (D74). Next: curves above the table, split/merge, Back to method and live edits of a running program; Reglo Volume mode for doses after a bench test; then the control variables (D49) as needed: ramp by rate first.
6. Method import: ~~file~~ (D74); link, notebook helper, JSON Schema.
7. **Department server** (D20, D22, D23): define; build the container (usable on the Pi as the interim); set up host, HTTPS and backups; streaming of records and media to the host; feedback → private issues; packages for Luma; station names; NU login.
8. ELN/Luma integration.
9. Safety when a station fails (§4): RET watchdog, pump doses in Volume mode (Reglo; LabV fixed-volume mode, register 1015); more devices.
10. **Hotplate safety, next steps** (§15): solvents from the method/reaction metadata set the plate cap automatically; RET watchdog mode 2; warn when the unit's safety limit is above the interlock maximum; set interlock defaults from recorded heat-ups.
11. **Innofluid pumps on the bench** (D60) when they arrive: wire the RS-485 chain from `src/modules/shared/innofluid/RS485-ADAPTER.md`, run each module's bench checklist, fix pins and anything that differs.
12. **Aiiboom SP30 syringe pump on the bench** (D67, D70): pinout, address and OEM framing done (2026-12-09). Next, after D71: Speed check reads ×1.00 on a move and a full stroke takes 3000 ÷ V s, `?` reads 0 after Empty, `Z…N0R` taken in one string, then Purge and Dose with the 500 µL syringe; then the rest of the checklist in `docs/manuals/aiiboom-sp30/notes.md` (REPEAT bit, `TR` reply with a standing error, status while initializing, port order on the head).

## 11. Ideas and improvements

Add ideas here with a date; move them to the roadmap when decided.

- 2026-10-22 — Pump: per-channel calibration from the app (`xY`/`xV`), so "Dispensed" becomes trustworthy.
- 2026-10-22 — Pump: set rotation direction per channel from methods, or check it like tubing.
- 2026-10-22 — Pump: dose a set volume (pump's Volume mode) as a method step; also a safety measure, since the pump then stops by itself if the Pi fails (§4).
- 2026-10-22 — User-adjustable video settings (time-lapse interval, clip length, continuous video) — not for now (D25).
- 2026-10-22 — Suggest gates when saving a manual session as a method (e.g. a change made right after the probe reached 60 °C).
- 2026-10-22 — "Same as last time" device-to-role assignment when rerunning a method.
- 2026-10-22 — Barcode/QR on the notebook page for the reaction ID.
- 2026-10-22 — Station dashboard: all Pis and their reactions on one page, through the server (§12, Remote access).
- 2026-10-26 — Hotplate: user marks which solvents are in the hood (ticks in the ⚠ list), the cap follows the lowest; later from the method's reagent list (§15).
- 2026-10-26 — Hotplate: heat-up "fingerprint" per flask/bath size from recorded runs, to tune the dynamic rules per setup instead of one default.
- 2026-10-26 — Record each rule's state and margin with the samples, to tune defaults from real runs and to see a margin shrink before a trip.
- 2026-10-26 — More cross-module rules: a second probe (EUROSTAR PT100 in the flask) must agree with the RET probe; pump stops when the flask is above a temperature; RET magnetic stirring stops when an overhead stirrer is in the flask.
- 2026-10-26 — Safety rule changes (toggles, settings) need a reason or an operator once login exists; a supervisor may lock some rules on.
- 2026-10-26 — Control variables for methods (ramp rate, constant torque, feed on temperature, stability/torque gates, per-method limits): catalogue and questions in [method-format.md](method-format.md#control-variables-to-decide-2026-10-26).
- 2026-10-26 — Methods list the safety rules (and capabilities) they need, checked at setup like required devices.
- 2026-10-26 — Hotplate: page-wide HOT banner (not only the card) and a sound on interlock trips, for someone at the hood not looking at the screen.

## 12. Department server and feedback (planned — D20, D21; to be defined)

**Status: direction agreed, design and implementation still to do.**

### Why a server

GitHub Pages only serves files: the app has nowhere private to keep a key or send data. A server on department hardware inside NU's network serves the app **and** receives what it sends back. The browser still runs on the Pi next to the equipment (Web Serial only reaches the USB ports of the computer the browser runs on); the server hosts the app and the data, not the device connections.

### Feedback box

- A box at the bottom of the page: type (bug, idea, comment), text, optional photo/screenshot.
- Context attached automatically: app version, connected devices and status, reaction ID if running, last ~50 log lines, browser.
- **Saved locally first** (browser storage) and sent to a configurable address (`/api/feedback` on the server); unsent items are queued and retried, and can be exported. Before a server exists the box works in local-only mode.
- The server stores each item, then files it as an issue in a **private** tracker (private GitHub repo with the token held on the server, or an NU-run tracker) and returns the issue number, which the app shows.

### What else the server enables (each to be decided separately)

- Reaction records stored centrally, not only in one browser.
- Reaction packages written to a server folder watched by a Luma Lab Connect agent (§8).
- Login with NU credentials (single sign-on): a real operator on every change.
- One deployment updates every Pi.

### Deployment (D22)

The server is one container image; the host is whatever the department provides. Most likely IT gives us a Linux VM and we run the container on it with Docker or Podman. If containers are not allowed, the same service installs directly on the VM, with more manual upkeep.

| Need | How |
| --- | --- |
| Data that survives updates (database, feedback queue, reaction records, packages) | A host folder mounted into the container, included in IT's backups |
| GitHub token and other secrets | A secrets file on the host; never in the image or the repo |
| HTTPS certificate | A reverse proxy in front (Caddy, or IT's own) holding NU's certificate |
| NU login (later) | IT's single sign-on at the proxy; the app receives the user's identity |
| Luma Lab Connect | Its agent runs on the host and watches the mounted packages folder |
| Updates | Pull the new image and restart; roll back the same way. Settings in one compose file in the repo |

Device control is unaffected: the Pi's browser still talks to the equipment over USB; the server hosts the app and receives data.

### Requirements

- HTTPS with a certificate trusted by the Pis' browsers (Web Serial needs a secure page); NU IT can likely issue one for an internal hostname.
- IT approval to run the service on the network; outbound access to GitHub if issues go there.
- A host for the container (VM or server) and a container runtime, or permission to install one.
- Backups of the mounted data folder.

### Remote access and scale

**Each Pi is a self-contained station**: its own browser, its own USB-connected modules, its own reaction. The server only hosts the app and receives data, so it is not the limit on how many Pis there can be — dozens to hundreds of Pis are a light load for one small server.

**Modules per Pi:** each module is one USB serial port, polled about once a second at 9600 baud, and ports work independently. A Pi 4/5 has 4 USB ports; with a powered USB hub, 8–10 modules per Pi is comfortable. The practical limit is the screen (cards and chart lanes), not the hardware.

**Controlling a Pi from a laptop:**

| Way | How | Scale | Notes |
| --- | --- | --- | --- |
| VNC / remote desktop (**chosen user model**, D23) | Raspberry Pi OS has a VNC server built in (turned on by the setup script, D39); connect from the laptop to `<station>.local` | One window per Pi; fine for a few stations | Needs network access to each Pi (IT firewall/VPN rules); a classic VNC password per station (D66, so macOS Screen Sharing works; replaced D40's no password), weak and unencrypted, lab network only; you see exactly what is at the hood |
| Remote view through the server (idea, not decided) | Each Pi's app publishes live state to the server; laptops open the app in a normal browser and see all stations on one dashboard; remote changes are sent back through the server to the Pi | All stations in one page | No VNC; uses NU login; every remote change recorded with the person's name |

**Safety rules for remote control (to define with lab policy):**
- Stop on the Pi (and STOP ALL) always wins over anything remote.
- Remote control requires login; remote view could be the default and control an explicit permission.
- Remote changes are marked as remote in the record; heater-on and large temperature jumps still need confirmation.
- If the Pi loses the server connection, the reaction continues locally under its last settings and the record keeps going on the Pi.
- Whether reactions may run unattended at all is a lab-policy question, not an app setting.

### Interim option

The Pi can run the same container for itself: pages served from `localhost` count as secure, so no certificate is needed, and the token stays on the Pi. Moving to the department server later is the same code on another machine.

### Station names (D38)

Each station Pi is named after a smith, a forge or a forged thing from myth. Families, so a group of stations reads as a set:

| Family | Names (hostname) | Notes |
| --- | --- | --- |
| Smith gods | `hephaestus` (Greek), `vulcan` (Roman), `sethlans` (Etruscan), `goibniu` (Irish), `gofannon` (Welsh), `ilmarinen` (Finnish, forged the Sampo), `svarog` (Slavic), `kothar` (Canaanite Kothar-wa-Khasis), `tvastar` (Vedic), `ogun` (Yoruba), `kurdalagon` (Ossetian), `tubalcain` (Genesis) | The main pool |
| Crews | `brokkr`, `eitri` (dwarf brothers who forged Mjölnir); `brontes`, `steropes`, `arges` (the Cyclopes at Hephaestus's forge) | For stations that sit together on one bench or hood |
| Forges | `etna`, `lemnos`, `mosychlos`, `nidavellir` | Good for shared or special-purpose stations (e.g. a test Pi) |
| Forged things | `mjolnir`, `gungnir`, `draupnir`, `gram`, `durendal` | Spares |

Rules: lowercase, no spaces or accents (hostnames, typed as `<name>.local` in VNC); each name is used once and never reused for a different Pi while old records still point to it; a label with the name goes on the Pi case. Avoid `wayland` (the Germanic smith) because it is also the Pi's display system and confuses troubleshooting.

Setup: flash Raspberry Pi OS (64-bit, desktop) with Imager using the station name as hostname and user `admin` (D41; password kept by the lab, not in this repo), then `STATION_NAME=hephaestus bash scripts/setup-station.sh` (D39). The script prints the station's VNC password once (D66); record it in the lab's station log.

### To define

- Host: VM or physical server, container platform available?, hostname; who administers it (department IT or us).
- Server stack inside the container (proposal: small Node service next to the static app, SQLite for storage).
- Issue destination: private GitHub repo or an NU tracker.
- Authentication: NU single sign-on or none at first.
- Which data moves to the server first: feedback only, or reaction records and packages too.
- Whether to start with the interim Pi-local server.
- Remote view/control through the server (beyond VNC): whether and when, and which safety rules apply.

## 13. Known limitations

- Recordings live in memory until downloaded; a reload loses them (fixed by roadmap item 1).
- No reaction ID, station name or operator in the record yet; the CSV files are named by date only.
- The app's on/off switches show only what was switched from the card; the safety rules judge running from the readings instead (plate rising, speed, pump running), so keypad starts are covered by them. `STATUS_1` on the RET could tell directly, once tested on the bench. Auto-start of recording happens only with a camera on the page.
- Camera media stays in that browser until downloaded; a new recording clears everything except the previous recording while it has not been downloaded (an older one is lost); clips need Chromium (WebCodecs); the encode rate on a Pi with VNC is untested; focus/exposure lock depends on the camera.
- Changes are logged as commands, not as "who changed what".
- VNC uses a classic 8-character password (D66, replacing D40's no password): it is weak, the connection is unencrypted, and the app cannot tell who is connected. The operator must be entered in the app once reaction IDs exist.
- Pump "Flow" is the set rate while running; "Dispensed" is an estimate until channels are calibrated. Channels started on the pump keypad are not known to the app (no flow or Dispensed for them); *Dose only while stirring* still sees them through the pump's running reply. Dispensed counts from when the unit was connected; only resetting a volume-limit trip sets it back to 0.
- Safety rules run only while a unit answers, except rules marked `whileSilent` (D61; so far the Innofluid pumps' *Run reading*, which latches a stop that is repeated every 5 s and goes through when the pump answers again). A pump that keeps running through a gap is counted in Dispensed when replies resume (Innofluid; the Reglo caps a gap at 10 s), but nothing can stop it during the gap. Innofluid's LabV fixed-volume mode would (§10 item 9).
- Innofluid pumps (D60) are built from protocol sheets and simulators only. Whether the pumps answer **reads** (function 03) of their run and speed registers is not shown in the ST-HandyPump sheet; without them *Run reading* stops the pump after 10 s. Pump-side RS-485 pins are not documented (adapter guide). ST-HandyPump Flow and Dispensed are only as good as its *mL per revolution* setting. A pump left in a menu refuses commands ("busy").
- Syringe pump Dose and Added to flask are counted from the plunger position sampled at each poll (about 1 s); a refill seen after a sample on the flask port counts that stroke as fully pushed, so the count errs high. The port order on the valve picture (1 on the left) and the loop and pause commands are bench checks.
- The Aiiboom SP30 syringe pump (D67, D70) is built from the maker's draft manual (SP30-Sn V1.0), its FlowPro app profile and a simulator; it was first built on another maker's manual (Keyto 5A33), and D70 corrected the speed scale, the init order and the position query. On the bench (2026-12-09) the power and RS-485 pins, the address (a rotary switch, 0 = address 1) and the OEM framing match, and the pump answered its firmware (`SP30SXH0.3V1.2.2_STD_6`); moves, the REPEAT bit and the status during initialization are not tried yet. It needs an initialization (which empties the syringe through the waste port) after every power-up and after every Stop, since terminating a move may lose steps. Moves run on the pump: a move in progress continues if the Pi or the link fails, but every move ends by itself at its target.
- Reglo ICC commands are from the manual and not yet bench-tested; its notes hold a 12-step bench plan. The max flow per tubing comes from the pump (`n?`) once connected; until the first answer the cap is 35 mL/min (8-roller chart). Direction is recorded but not shown on the card.
- RET watchdog is documented but unused until tested.
- **Hotplate safety (§15) is software**: it cannot act if the browser, the Pi or the USB link is down. The hardware cut-off is the RET's own safety temperature (read as "Safety limit", set on the unit, default up to 380 °C): set it on each unit to just above the hottest plate a reaction needs. The interlock thresholds are first guesses from the simulator; check them on the bench with a real flask/oil bath (a big bath may need a larger "plate above setpoint", a slow one a lower "probe check: min rise", a big cold addition a larger "probe drop trip"; reflux starting at setpoint may trip the steady-gap rule).
- Cross-module rules assume **one reactor per page**: every stirrer on the page is taken to stir this flask.
- "Stirring" is judged from the stirrer's speed reading (above 20 rpm). A paddle that slips on its shaft, or a stir bar that decouples, still shows speed.
- The stir bar decoupling is not seen directly (speed shows the motor, not the bar); only its effect on the plate–probe gap is.
- The solvent list is a fixed reference list, not tied to what is actually in the flask.
- RET balance: mass needs the weighing key (G) pressed on the unit; the tare is the app's, not the RET's (its display shows gross).
- Our RET has a blank stored name, so Auto-detect cannot identify it; pick the model in Add device (D30). The RET simulator answers a valid name.
- The NAMUR simulator never echoes writes or sends unsolicited lines, and ignores line ends; the reply checks of D58 are tested with a fake port, not against real echoes.

## 14. Open questions

- Which ELN, and what reaction ID format?
- How Luma Lab Connect expects files (folder, naming, data model) and how it links to an experiment.
- Override default during method runs: this step only, or rest of the run?
- Who confirms prompts — needs operator identity (login)?
- Pump direction: set by methods or only checked?
- Camera model and mounting position.
- Exact time-lapse interval and clip length after a load test on the station Pi (720p fixed, D25).
- Which units must use a watchdog, and what a reaction should do if its Pi fails (lab policy).
- How long a station may run disconnected from the host, and how much local storage to allow for the queue.
- Video retention on the host, storage size, and NU/department policy on recording in labs.
- Should any change start a recording even without a camera (one step closer to always-on recording, D14)?
- How to tighten VNC beyond the classic password (D66; was D40's open access): lab subnet only, a lab network from IT, a shared password, or the server dashboard with NU login. Ask NU IT what is allowed on the building network.
- How each Pi gets its station name: today the setup script passes it as `?station=<hostname>` (D39); the app should read it and put it in every record, and later the server may register stations itself.
- Does `OUT_NAME IKARET` restore our RET's name permanently?
- RET: how far above setpoint does the plate run during a normal heat-up (small flask, large flask, oil bath)? Sets the default for "plate above setpoint" (D32).
- RET: what does `IN_PV_1` read with the probe unplugged, and does the unit then regulate on the plate? Should the interlock also refuse heating when the probe reading is missing?
- RET: can the safety temperature be read as the set value (`IN_SP_3`) and should the app warn when it is above the interlock's plate maximum? Should the watchdog (`OUT_WD2` with `OUT_SP_12`) be armed so the unit drops to a safe temperature if the Pi dies?
- Should *Overhead stirring* also trip when someone turns the stirrer off on purpose while heating (today: yes, after 5 s), or only on a stall/error? Same for *Dose only while stirring*.
- Reglo ICC: does `1E` (is running) answer for the whole pump or only channel 1 with channel addressing on? If only channel 1, a running channel 2 would be marked off: the driver must then switch to per-channel status events (`^U`) before real dosing. The simulator assumes pump-wide. Full list of pump questions and the bench plan: `docs/manuals/reglo-icc/notes.md`.
- Innofluid (D60): is the "Standard MODBUS" sheet the ST-HandyPump's register map (start 1000) or does it use the Lab V map (start 1008)? Do both answer reads? Even parity? Bench checklists: `docs/manuals/innofluid-st-handypump/notes.md`, `docs/manuals/innofluid-labv1/notes.md`.
- ~~Innofluid SP30-S6-01 ("6-port syringe pump, ceramic", on the same quote): a syringe pump drive or only its valve head?~~ A complete Aiiboom syringe pump with RS-232/485/CAN; module `aiiboom-sp30` (D67), now on the maker's SP30-Sn manual (D70). Pinout, address and OEM framing confirmed on the bench; the rest in `docs/manuals/aiiboom-sp30/notes.md`.
- EUROSTAR: does it echo writes such as `START_4`, and is its documented line end (blank CR blank LF) read as an extra command? The reply checks (D58) drop such lines, but the bench log will show whether they happen.
- EUROSTAR: after `STOP_4` / `START_4`, does `IN_SP_4` read 0 (set speed cleared) or the old value with the motor not turning? The card handles both (D33); the answer decides whether the driver should resend the speed on Motor on.
- Department server: host (VM/container platform), hostname, administration, stack, issue destination, login (§12 "To define").

## 15. Hotplate safety (RET)

**The hazard.** With the PT100 plugged in, the RET heats the plate until the *probe* reaches the setpoint. A probe that is not in the medium never gets there, so the plate runs to the unit's safety limit (up to 380 °C). A plate that hot burns skin and can ignite solvent vapour.

**Layers, outermost first.**

| Layer | What it does | Works when the Pi/browser is down? | Status |
| --- | --- | --- | --- |
| Unit safety limit (set on the RET; read as "Safety limit", `IN_PV_3`) | Hard cut-off in the unit | **Yes** | Exists; set per unit to just above the hottest plate any reaction needs |
| RET watchdog mode 2 (`OUT_WD2@m` + `OUT_SP_12@n`) | Unit drops to a safe temperature if the app stops talking | **Yes** | Planned; not bench-tested (§14) |
| Module safety rules, static (D32, D34, D43) | Heater off + lockout | No | Built |
| Module safety rules, dynamic (D35, D43) | Heater off + lockout, earlier | No | Built |
| Module safety rules watching other modules (D44) | Heater off when the overhead stirrer stops | No | Built |
| HOT state (D36), solvent list (D37) | Make the hazard visible; one-click cap | No | Built |

**Safety rules** (`src/modules/ret-control-visc/safety.ts`, D43). Checked after every poll (1 s), whether the heater was switched on from the card or the keypad. Any rule sends `STOP_1`, latches, repeats `STOP_1` every 5 s while the condition lasts, and refuses Heater on until **Reset safety stop** on the card; reset is refused while a rule still trips. Each rule's live state, numbers, *why*, settings and on/off toggle are on its row in the card's Safety section, saved per unit with the page; rules 1, 2 and 2b are always on (D45, D58). Dynamic rules only add trips (D35). A failed read (one value missing for one poll) is skipped by the rules that look back, not taken as a change.

| # | Rule (name on the card) | Default | Catches |
| --- | --- | --- | --- |
| 1 | *Plate maximum* — plate above the maximum | 250 °C | Anything; also keep it below solvent autoignition (list below) |
| 2 | *Plate above setpoint* — plate more than *N* above the setpoint and not cooling (lowering the setpoint over a hot plate does not trip) | 30 °C | Probe out of the medium at low and medium setpoints |
| 2b | *Plate reading* — no plate reading for 10 s with the heater on (D58) | — | Rules 1 and 2 blind because the unit stopped reporting the plate while still answering other reads |
| 3 | *Probe responds* — plate ≥ 40 °C above the probe, probe below setpoint, and over 5 min the probe rises less than 3 % of the mean gap (never less than 1 °C) | 40 °C, 5 min, 3 % | Probe beside the flask or hanging in warm air; scales with how hard the plate is driving |
| 4 | *Probe drop* — probe falls ≥ 10 °C within 2 min, setpoint unchanged, probe more than 5 °C below setpoint, heating | 10 °C | Probe pulled out mid-run (seconds, not minutes) |
| 5 | *Probe present* — probe reading missing or implausible (below −40 or above 400 °C) for 10 s while heating, after a probe was seen this session | — | Probe unplugged mid-run. Plate-only use without a probe is not affected |
| 6 | *Steady gap* — once the probe has held the setpoint (±1.5 °C) for 3 min, the median plate–probe gap is learned (relearned on each setpoint change, only ever lowered); trip if the gap exceeds it by *N* for 30 s | 15 °C | Probe lifted slowly, flask boiling dry, stir bar decoupled, vessel moved |
| 7 | *Overhead stirring* (with `overhead-stirrer`, D44) — heating, and an overhead stirrer that was stirring stops or stops answering for *N* s; heating before it ever stirred shows amber only. Listed under *Watched by* on the stirrer's card; Motor off there asks first (D46) | 5 s | Stirrer switched off, stalled, in error or unplugged while the plate heats an unstirred flask |

The Safety section's heading shows the overall state and the plate cut-off ("Safety · 8 of 8 rules on · 4 active · Plate cut-off 80 °C"); each rule's row shows its live line, e.g. "Gap 12.4 °C · learned 11.8 °C · stops above 26.8 °C".

**HOT state (D36).** HOT and the plate temperature in the card header from 50 °C plate, heating or not; the card gets an orange edge. When the unit stops answering, is unplugged, or the page reloads without it, the card shows MAY BE HOT with the last reading and its time, for up to an hour (the last reading is saved with the page).

**Solvent autoignition list (D37).** A ⚠ section on the RET card lists common lab solvents with the lowest autoignition temperature found across Engineering ToolBox, ABB's Hazlux ignition-temperature table, Wikipedia and McMaster chemistry safety (sources differ by tens of degrees; acetonitrile 220 vs 524 °C). Reference = the larger of the current plate cut-off and the plate reading. Red rows: the plate may reach that temperature now; amber: within 50 °C; the summary shows the count. Each row whose cap would tighten the maximum has **Cap plate at** (autoignition − 20 °C, rounded down to 5), which after a confirm sets "Max plate temperature" and is logged. It is a reminder, not an SDS; bath oils need their own SDS check. Data: `src/modules/ret-control-visc/solvents.ts`.

**Overlooked situations considered (2026-10-26).**

| Situation | Covered by |
| --- | --- |
| Probe left out of the flask at start | Rules 2, 3 |
| Probe in warm air above the flask | Rule 3 |
| Probe pulled out mid-run | Rule 4, then 6 and 2 |
| Probe unplugged mid-run | Rule 5 (what the RET itself does then is an open question, §14) |
| Setpoint above the solvent's boiling point / boiling dry | Rules 3 and 6 |
| Stir bar decoupled | Rule 6, indirectly (§13) |
| Overhead stirrer stops while heating | Rule 7 |
| Solvent autoignition below the plate temperature | Solvent list + Cap plate at (manual); automatic cap is roadmap item 10 |
| Plate still hot after the run | HOT / MAY BE HOT |
| Pi, browser or USB failure | Unit safety limit only; watchdog mode 2 planned |
| Heater started from the keypad | All rules act on the readings, not the app's switch state (2b needs the heater switch) |
| Plate reading lost while the unit still answers | Rule 2b (D58) |
| A late or echoed reply read as another value | Replies checked against their command (D58, §4) |

**To check on the bench:** plate overshoot in normal heat-ups (small flask, large flask, oil bath) to set rules 2–3; how far a cold addition drops the probe (rule 4); reflux onset vs rule 6; what the RET reports and does with the probe unplugged; watchdog mode 2.

## Keeping this document current

- **Every commit that changes behaviour updates this file**: §3 if anything recorded or saved changes, §4 if the architecture changes, §5 for any new decision, §10–§15 as items move. Update "Last reviewed" at the top.
- Decisions are never deleted; add a new one that says which it supersedes (e.g. "supersedes D8").
- New ideas go in §11 with a date; problems found in use go in §13 or as GitHub issues.
- The same rule is in [`CLAUDE.md`](../CLAUDE.md) for AI-assisted changes and in the pull request template.
