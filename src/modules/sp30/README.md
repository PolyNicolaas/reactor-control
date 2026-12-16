# SP30-S6-01 syringe pump — how this module is built

A 30 mm syringe pump with a 6-port rotary shear valve (P/N 806010005), on **RS-485 or RS-232** with the
**OEM** protocol (checksummed frames). **Read it for**: a unit that *moves to positions* instead of running at a speed, setpoints
in other units than the wire's (mL on the card, plunger increments on the wire), a switch whose command depends
on settings, and a checksummed bus protocol that can resend a command without it running twice.
Manual facts: [`docs/manuals/sp30/notes.md`](../../../docs/manuals/sp30/notes.md).

**Which manual:** the **SP30-Sn Series Manual** (V1.0, 2026.08), received 2026-12-09. "p." in the code is that manual. The
SP30's commands are its own, not based on another maker's. **FlowPro** is an app developed in-house by Elexan, the
supplier; it has no connection to the pump's maker. We cite it for bench-measured speeds. The first version of this module was
written from the manual of an unrelated pump (Keyto 5A33) before the SP30's arrived; "Keyto p." remains only where
the SP30 manual is silent, and those points are assumptions until checked on the bench. What D70 corrected is a
table in `notes.md`.

| File | What it shows |
| --- | --- |
| [`module.ts`](module.ts) | Readings from `Q ? ?6 ?2 ?28`; mL ↔ increments; `planTransfer` builds a dose or purge as one looped command; `switchCommand` builds the initialization, the dose and the purge from settings and local setpoints; `derive` ends a job when the pump is idle |
| [`safety.ts`](safety.ts) | Six rules, including one that holds the plumbing (syringe size, flask and waste ports) |
| [`constants.ts`](constants.ts) | Stroke (3000 increments), V per stroke in N0 (3000, D71; 12,000 is for N2), V range: shared by the module and its rules |
| [`sim.ts`](sim.ts) | A pump that answers real OEM frames: moves at V increments/s in N0 (`speedFactor` fakes a wrong scale, `timeScale` a faster clock), refuses `N` before `Z` and `?0`, loops (`g…G`), pauses (`M`), speed changes inside a job, refuses a move while moving, overload fault |
| [`../../ui/views/rotaryValve.ts`](../../ui/views/rotaryValve.ts) | The valve picture on the card (`views` in the driver) |
| [`sp30.test.ts`](sp30.test.ts) | Driver against the simulator; every rule, tripping and not |
| [`../../core/syringeOem.ts`](../../core/syringeOem.ts) | The protocol: frames, checksum, sequence and REPEAT bit, one bus per port |

## Wiring (DA-15 on the pump, manual p. 8)

| DB15 pin | Signal | Goes to |
| --- | --- | --- |
| 1 | +24 V DC ± 10 %, 2 A (p. 3) | power supply **+** |
| 9, 10 | GND | power supply **−**, and the GND of the USB–RS-485 adapter |
| 11 | RS-485 A | adapter **A** (D+) |
| 12 | RS-485 B | adapter **B** (D−) |
| 2, 3 | RS-232 TXD, RXD (with GND pin 10) | only if using RS-232 instead |

**Before the first power-up**: check the supply with a meter (about 24 V, right polarity), and make sure pins 9/10
and the power **−** are connected. Connect and disconnect the DB15 with the power off (Keyto p. 9–10). The pump's
LED blinks when it has power (Keyto p. 43). If nothing answers, swap A and B first. Several pumps on one RS-485
line: switch **U6** ON on the first pump, OFF on the others, each pump on its own supply (p. 11–12).

**Address**: a 16-position **dial** (0–F, p. 9). Dial 0 = **address 1** (bench ✓ 2026-12-09); dial n = address
n + 1, up to E = 15. **F = self-test**: the pump initializes and moves the plunger up and down by itself. Don't use it
with liquid connected.

**Bench, 2026-12-09:** with 24 V on pins 1 and 9/10 and RS-485 on 11/12 the pump blinks green and answers `?23` at
9600 baud in **both** OEM and DT framing with `SP30SXH0.3V1.2.2_STD_6`, status 0x60 (idle, no error). So the
pinout and framing in the manual hold for our pump. Its OEM reply starts with a stray `FF` byte; the transport drops
anything before STX.

Power and RS-485 pins confirmed on our pump (bench, 2026-12-09). RS-232 and the aux pins are not tried.

## How the app drives it, and why

- **OEM protocol, not DT** (`core/syringeOem.ts`). Both work on RS-232/485; DT has no checksum and no parity (p. 13), so
  a garbled byte could change a number in a move. OEM frames carry an XOR checksum (p. 14) and a sequence number; a
  command whose reply was lost is sent again with the REPEAT bit so that the pump does not run it twice. That bit comes from Keyto p. 20, not from the
  SP30 manual, so it is **an assumption until checked on the bench**.
  The SP30 manual shows the sequence byte "fixed 31"; our pump takes the cycling one too (bench). Elexan's
  FlowPro app speaks DT: our pump answered both on the bench without a power cycle.
- **Drive on = initialize** with `Z<force>,0,<waste port>N0R`: valve and plunger homing with the **waste port as
  the output port** (p. 23), then step mode N0 (3000 increments per stroke, p. 22). **Z comes first**: the SP30
  refuses N before it is initialized (confirmed by Elexan). Initializing pushes the plunger to the top, so whatever
  is in the syringe goes out of that port: the card asks first, and the *Ports and syringe* rule refuses a waste
  port equal to the flask port. Force from the syringe size (p. 23): full for ≥ 1 mL, half for 250–500 µL, a
  third below. The pump then backs the plunger off the top by its dead volume `k` (default 80 increments,
  p. 27) and calls that position 0.
- **Drive off, Stop all, every safety stop = `TR`** (terminate, p. 31). It stops the plunger part way (a valve
  turn finishes first), which may lose steps; initialize again afterwards (Keyto p. 31).
- **Syringe volume is a position.** "Syringe volume 2.5 mL" on a 5 mL syringe = plunger at 1500 of 3000 increments
  (`A1500`, p. 24). Raise it to draw in through the valve's current port, lower it to push out.
- **Every move carries its rate** (`V<pulses/s>A<pos>R`): initializing resets the pump's speed to its default
  (1400 pulses/s = 35 mL/min on a 5 mL syringe, p. 26). The card refuses a move until a rate is set.
  **In N0, V counts the 3000 position increments per stroke**: V = mL/min ÷ 60 × 3000 ÷ syringe mL (D71). The
  12,000 pulses per stroke of p. 22 and FlowPro was measured in N2; used in N0 (D70) it ran our pump about
  4× faster than set. The pump takes V 5–6000 (p. 26), so a syringe runs 0.1 × to 120 × its size per minute.
  **Speed check** on the card = measured plunger speed ÷ the rate V stands for (median of clean polls while it
  moves): ×1.00 means the scale is right; anything else, tell us before dosing.
- **Valve port = `B<n>R`**, the shortest path to port n (p. 28). Note a rotary valve passes other ports on the way.
- **One move at a time.** The pump refuses a move while one runs (error 15, Keyto p. 44); the card shows that refusal.
  Nothing is queued on the pump by the app.
- **Flow and Added to flask come from the plunger position** (`?`, p. 21; not `?0`, which is not a report
  command on the SP30 and read 96 on our pump), not from the set rate: pushed out while the
  valve is on the flask port counts as added (and errs high if the valve turned mid-poll). Only "dosing into the
  flask" counts as `running` for the stirring rule; refills and pushes to waste don't.
- **A pump that loses its initialization** (power cycle: error 7 while idle, two polls) turns the Drive off on the
  card, logged as stopped on the unit.

## Dose, purge and the card (D68, D72)

| Section | What is there |
| --- | --- |
| **Dose** | *Dose* switch; *Pause* while it runs, *Resume* while paused; *Zero counters* while it is off · Dosed, Left, Added to flask · *Dose* (mL), *Dose rate*, *Fill rate* (kept by the app, taken as typed, sent with the job) |
| **Purge** | *Purge* switch; *Pause* / *Resume* · Purged, Left (mL pushed out of the waste port since Purge was switched on) · *Purge volume* (mL) |
| **Syringe and valve** | *Drive* switch (initialize / stop); *Empty to waste* (`B<waste>M1500V<fill>A0R`) and *Start over*, both hidden while a job runs · In syringe, Flow, Speed check · the valve picture (tap a port to turn the valve; the port number is polled and recorded but has no row) · *Syringe volume* (manual plunger position) · the safety rules |

Buttons appear only when they can be used (`shownWhen` on an action), so the card shows what to do next.

- **Pause** (D72) sends `TR`: the pump stops where it is, the job's switch stays on and the card shows *Paused*.
  While paused you can turn the valve, move the plunger and empty to waste; a new job cannot start. **Resume**
  rebuilds the rest from the state now (`resumeCommand`): what is in the syringe goes out of the job's port first
  (no more than *Left*), then fresh strokes from the reagent port. *Left* errs low (Added to flask errs high), so a
  resumed dose can come out a little short, never over. Switching the job off ends the pause.
- **Start over** (D72) sends `TR`, then initializes (empties the syringe to waste), ends any job and pause, and
  sets Dosed, Added to flask and Purged to 0. Dose, rates and purge volume are kept. Refused while a safety stop
  locks out the drive (reset that first); a later command the pump refuses as busy is retried for 3 s.

- **Purge** primes the reagent line and the syringe: it draws from the reagent port and pushes to the waste port at the fill
  rate until the purge volume has gone through, so no air is left. Run it before the first dose of a reagent.
- **Dose** draws from the reagent port at the fill rate and pushes into the flask port at the dose rate, refilling as
  often as needed (a 2 mL dose with a 0.5 mL syringe = 4 strokes).
- Each is **one command string** the pump runs by itself: `B<from>V<fill>A<n>M200B<to>V<push>A0M200` per stroke, full
  strokes inside `g…G<n>` (p. 29), then a part stroke. The switch turns itself off when the pump is idle again.
  Switching it off sends `TR`. `G0` would loop forever and is never sent (tested).
- Both need Drive on (initialized) and an empty syringe (*Empty to waste* does that), and refuse while another job or move runs.
- **Syringe size must be entered** (Safety → Ports and syringe): the pump cannot report it. Until then nothing moves
  and volumes show —. Our bench syringe is 0.5 mL (500 µL), which runs 0.05–60 mL/min.
- The rate and volume limits are choices for the reaction, not pump settings; set them per reaction.

## Safety rules

| Rule | Trips when | Default | Turns off |
| --- | --- | --- | --- |
| Ports and syringe *(always on)* | waste or reagent port = flask port, or a port beyond the valve's count. Holds the syringe size and port numbers the module uses; warns while the syringe size is not set | not set, flask 1, reagent 2, waste 6, 6 ports | drive, dose, purge |
| Pump error *(always on)* | the pump reports an overload or failure (errors 1, 8 valve command failed, 9, 10, 12): once when it appears; then it waits for an initialization | — | drive, dose, purge |
| Status reading *(always on, runs while silent)* | no status for 5 s with the drive on (the stop repeats every 5 s until the pump takes it) | 5 s | drive, dose, purge |
| Max rate into flask | pushing into the flask faster than the limit (the pump's speed, or the rate measured from the plunger + 25 %) | on, 5 mL/min | drive, dose, purge |
| Volume limit | Added to flask reaches the maximum (Reset sets it back to 0) | off (5 mL) | drive, dose, purge |
| Dose only while stirring *(with stirrer)* | dosing into the flask while nothing on the page stirs, for N s | 5 s | drive, dose, purge |

## Still to check on the bench

See [`notes.md`](../../../docs/manuals/sp30/notes.md): a full stroke takes 3000 ÷ V seconds and Speed check reads ×1.00,
`?` reads 0 after emptying, `Z…N0R` is taken in one string, the REPEAT bit, whether the reply to `TR` carries a
standing overload, port order on the head, the reply time, and what the status shows while initializing.
