# Innofluid ST-HandyPump — how this module is built

Single-channel peristaltic pump (HandyPump01 head), speed in rpm, on **RS-485 Modbus RTU**. **Read it for**: a
binary protocol (`core/modbus.ts`), several pumps sharing one cable (each card owns an address), a flow the app
must compute because the pump only knows rpm, and a **job the app times** because the pump cannot (Dose).
Manual facts with pages: [`docs/manuals/innofluid-st-handypump/notes.md`](../../../docs/manuals/innofluid-st-handypump/notes.md).

**Connecting the hardware:** [RS-485 adapter, wiring and first test](../shared/innofluid/RS485-ADAPTER.md) —
covers both Innofluid modules: which adapter to buy or build, how to daisy-chain, pump settings, bench test.

| File | What it shows |
| --- | --- |
| [`module.ts`](module.ts) | `protocol: MODBUS`, registers as text commands (`R1000`, `WF1002=58.8`), `derive()` turning rpm into mL/min with the tubing |
| [`dosing.ts`](dosing.ts) | The Dose job: what to send next and when (`nextStep`), metering, pause and resume |
| [`tubing.ts`](tubing.ts) | The maker's flow table: inner diameter → mL per turn |
| [`safety.ts`](safety.ts) | The shared pump rules, each ending both Pump and Dose |
| [`sim.ts`](sim.ts) | A register bank behind real Modbus frames (`../shared/innofluid/modbusSim.ts`) |
| [`innofluid-st-handypump.test.ts`](innofluid-st-handypump.test.ts) | The driver against the simulator, keypad starts and stops, every rule tripping and not tripping |
| [`dosing.test.ts`](dosing.test.ts) | Doses on a fake clock, measured from the pump's own registers |
| [`../shared/innofluid/`](../shared/innofluid/) | Shared by both Innofluid modules: `modbusSim.ts`, `pumpSafety.ts`, `RS485-ADAPTER.md` |

## Choices, and why

- **RS-485 Modbus, not RS-232.** Innofluid's RS-232 "N series" commands toggle (`q`, `h`), are not acknowledged, push
  a status line every second and allow one pump per port. Modbus writes are echoed (the app checks the echo), the
  pump answers with an error code in words, and up to 32 pumps share one cable (D60).
- **The address is the card's, not the command's.** Commands carry no address (`W1000=1`); the card's transport adds
  it. Every card on the same cable shares one bus (one port, one frame on the wire at a time). Add device asks for
  the address; Auto-detect does not try Modbus (a Modbus pump has no name to report).
- **Tubing inner diameter → mL per turn.** The sheet has no tubing or flow register. The diameter (kept with the page, not
  part of a program) fills in *mL per turn* from the maker's table; a calibrated value can be typed over it, and changing
  the diameter fills it in afresh. With neither set, the largest tubing (1.22) is assumed so Dispensed reads high.
- **Dose** (volume, rate, how many, one every … min): the app sets the speed, starts, and stops when speed × mL per turn ×
  time reaches the volume; the next dose starts the interval after the previous one *started*. Metered from the pump's
  answers to start and stop and the speed it reports, so the knob, a late stop or a link gap is counted as it happened.
  Values may be changed while it runs. Under 1 s a dose is refused (start and stop each take up to about 0.1 s).
  **The pump cannot do this by itself over Modbus, so if the page, the Pi or the cable dies during a dose it keeps turning.**
- **Dose now** gives one dose at once at the Dose and Rate on the card, whatever *How many* says, without asking first. While a
  series waits, it brings the next dose forward (same total; the interval counts from it). Not shown while a dose goes in.
- **A start without an answer is followed by a stop**: the pump may have taken it, and nothing would be timing it.
- **Stopped or reversed on the pump's own keys** during a dose: the dose pauses and says why; Resume gives the rest.
- **Dispensed errs high, never low** (`pumpVolume` in `../shared/innofluid/pumpSafety.ts`): a failed speed read uses
  the last speed; time is counted while the pump runs now or ran at the previous poll, across gaps with no replies;
  a "stopped" reply switches the card off only on two polls in a row while it is on (one poll can race a start).
- **Speed max 300 rpm** from the HandyPump datasheet and user manual (p. 8; the generic sheet says 600).
- **Wiring** (user manual p. 3–4, 8): RS-485 **A+ on pin 5, B− on pin 4** of the 15-pin external-control connector;
  no ground pin is named. Address 1–32 is set on the pump: stop it, press the knob, turn, press again (p. 3).
  If the pump is in external **level** mode (pin 3 active), Modbus cannot start, stop or reverse it (p. 5).
  The pump also speaks Modbus on its USB-B port (p. 7): not used yet (see notes).
- **Running is read** from register 1000 every poll. Whether the pump answers reads is not shown in the sheet —
  the first bench check. Without it, *Run reading* stops the pump after 10 s.
- **Direction** is reversed from the picture, only while the pump stands still (D76). The user says which tube end goes to the
  flask; a dose is refused, or pauses, while the pump would pull out of it. Flow is then negative and what comes back is
  recorded as *Pulled back out*, never subtracted from Dispensed. The tube runs over the top of the rotor, so clockwise
  = left to right; if the bench shows otherwise, *Swap tube ends* puts the picture and the checks right.
- **No broadcast.** The two Innofluid maps put start/stop in different registers, so each pump is stopped by its own
  address; Stop all does that for every card.
- **`provides: ['pump', 'dosing']`**.

## Safety rules

| Rule | Trips when | Default | Turns off |
| --- | --- | --- | --- |
| Run reading *(always on, runs even while the pump is silent)* | the pump stops reporting whether it runs, for 10 s, while switched on — a register it will not read, or no reply at all (the stop then repeats every 5 s until the pump takes it) | 10 s | the pump |
| Volume limit | Dispensed reaches the maximum | off (10 mL) | the pump, and the dose or series |
| Dose only while stirring *(with stirrer)* | the pump runs (switch or keypad), or a series of doses is going on, while a connected stirrer is there and nothing stirs, for N s. A single dose shorter than N s is over before it acts | 5 s | the pump, and the dose or series |

Rules are shared with the LabV1 module (`../shared/innofluid/pumpSafety.ts`). Resetting a volume trip sets Dispensed
back to 0 (`onReset`).

## Still to check on the bench

See the checklist in [`notes.md`](../../../docs/manuals/innofluid-st-handypump/notes.md): pins, reads with function
03, even parity (the sheet says even), the connector type and whether a ground is needed, keypad start/stop seen in
`R1000`, mL per turn per tubing, which way clockwise moves the liquid, and whether the USB port is usable instead of the adapter.
