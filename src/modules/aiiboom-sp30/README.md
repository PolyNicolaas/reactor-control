# Aiiboom SP30-S6-01 syringe pump — how this module is built

A 30 mm syringe pump with a 6-port rotary shear valve (Aiiboom P/N 806010005), on **RS-485 or RS-232** with the
Keyto **OEM** protocol. **Read it for**: a unit that *moves to positions* instead of running at a speed, setpoints
in other units than the wire's (mL on the card, plunger increments on the wire), a switch whose command depends
on settings, and a checksummed bus protocol that can resend a command without it running twice.
Manual facts: [`docs/manuals/aiiboom-sp30/notes.md`](../../../docs/manuals/aiiboom-sp30/notes.md).

**Which manual:** Aiiboom publishes none. We run the pump on the **Keyto 5A33 manual** (G-5AXX-007 v1.3), the
same 30 mm design and the Cavro-style command set (the user's choice, 2026-12-09). Every fact the code uses is
in that manual; whether our Aiiboom pump does the same is checked on the bench, row by row, in `notes.md`.

| File | What it shows |
| --- | --- |
| [`module.ts`](module.ts) | Readings from `Q ?0 ?6 ?2 ?28`; mL ↔ increments; `planTransfer` builds a dose or purge as one looped command; `switchCommand` builds the initialization, the dose and the purge from settings and local setpoints; `derive` ends a job when the pump is idle |
| [`safety.ts`](safety.ts) | Six rules, including one that holds the plumbing (syringe size, flask and waste ports) |
| [`sim.ts`](sim.ts) | A pump that answers real OEM frames: moves in real time, loops (`g…G`), pauses (`M`), speed changes inside a job, refuses a move while moving, overload fault |
| [`../../ui/views/rotaryValve.ts`](../../ui/views/rotaryValve.ts) | The valve picture on the card (`views` in the driver) |
| [`aiiboom-sp30.test.ts`](aiiboom-sp30.test.ts) | Driver against the simulator; every rule, tripping and not |
| [`../../core/keyto.ts`](../../core/keyto.ts) | The protocol: frames, checksum, sequence and REPEAT bit, one bus per port |

## Wiring (DB15 on the pump, manual p. 10)

| DB15 pin | Signal | Goes to |
| --- | --- | --- |
| 1 | +24 V DC in (≥ 2 A) | power supply **+** |
| 9, 10 | GND | power supply **−**, and the GND of the USB–RS-485 adapter |
| 11 | RS-485 A | adapter **A** (D+) |
| 12 | RS-485 B | adapter **B** (D−) |
| 2, 3 | RS-232 TXD, RXD (with GND pin 10) | only if using RS-232 instead |

**Before the first power-up**: check the supply with a meter (about 24 V, right polarity), and make sure pins 9/10
and the power **−** are connected. Connect and disconnect the DB15 with the power off (p. 9, p. 10). The pump's
LED blinks when it has power (Q&A 1, p. 43). If nothing answers, swap A and B first.

**Address**: our SP30 has a **rotary switch** (0–F), where the Keyto pump has DIP switches (p. 11). Position 0 =
**address 1** (bench ✓ 2026-12-09); position n = address n + 1. Position F is self-test on Keyto pumps: do not use it.

**Bench, 2026-12-09:** with 24 V on pins 1 and 9/10 and RS-485 on 11/12 the pump blinks green and answers `?23` at
9600 baud in **both** OEM and DT framing with `SP30SXH0.3V1.2.2_STD_6`, status 0x60 (idle, no error). So the
Keyto pinout and protocol hold for our pump. Its OEM reply starts with a stray `FF` byte; the transport drops
anything before STX.

Power and RS-485 pins confirmed on our pump (bench, 2026-12-09). RS-232 and the aux pins are not tried.

## How the app drives it, and why

- **OEM protocol, not DT** (`core/keyto.ts`). Both work on RS-232/485; DT has no checksum and no parity (p. 17), so
  a garbled byte could change a number in a move. OEM frames carry an XOR checksum and a sequence number; a
  command whose reply was lost is sent again with the REPEAT bit and the pump does not run it twice (p. 20). The
  manual recommends OEM for serial (Q&A 4, p. 43). The pump locks to the first protocol it hears after power-up
  (p. 43): don't mix it with the maker's test program without a power cycle.
- **Drive on = initialize** with `N0Z<force>,0,<waste port>R`: step mode N0 (3000 increments per stroke, p. 22),
  then valve and plunger homing with the **waste port as the output port** (Table 19, p. 24). Initializing pushes
  the plunger to the top, so whatever is in the syringe goes out of that port: the card asks first, and the
  *Ports and syringe* rule refuses a waste port equal to the flask port. Force from the syringe size (Table 18):
  full for ≥ 1 mL, ⅔ for 250–500 µL, ⅓ below.
- **Drive off, Stop all, every safety stop = `TR`** (terminate, p. 31). It stops the plunger part way, which may
  lose steps; the manual recommends initializing again afterwards.
- **Syringe volume is a position.** "Syringe volume 2.5 mL" on a 5 mL syringe = plunger at 1500 of 3000 increments
  (`A1500`, p. 27). Lower it to draw in through the valve's current port, raise it to push out.
- **Every move carries its rate** (`V<inc/s>A<pos>R`): initializing resets the pump's speed to its fast default
  (1400 increments/s = 140 mL/min on a 5 mL syringe, p. 27). The card refuses a move until a Rate is set.
  Rate in mL/min ↔ increments/s with the syringe size; the pump takes 5–6000 increments/s (p. 28).
- **Valve port = `B<n>R`**, the optimal path to port n (p. 26). Note a rotary valve passes other ports on the way.
- **One move at a time.** The pump refuses a move while one runs (error 15, p. 44); the card shows that refusal.
  Nothing is queued on the pump by the app.
- **Flow and Added to flask come from the plunger position** (`?0`), not from the set rate: pushed out while the
  valve is on the flask port counts as added (and errs high if the valve turned mid-poll). Only "dosing into the
  flask" counts as `running` for the stirring rule; refills and pushes to waste don't.
- **A pump that loses its initialization** (power cycle: error 7 while idle, two polls) turns the Drive off on the
  card, logged as stopped on the unit.

## Dose, purge and the card (D68)

| Section | What is there |
| --- | --- |
| **Dose** | *Dose* switch, *Zero counters* button · Dosed, Left, Added to flask · *Dose* (mL), *Dose rate*, *Fill rate* (kept by the app, sent with the job) |
| **Purge** | *Purge* switch · *Purge volume* (mL) |
| **Syringe** | *Drive* switch (initialize / stop), *Empty to waste* button (`B<waste>M1500V<fill>A0R`) · In syringe, Flow · *Syringe volume* (manual plunger position) · the safety rules |
| **Valve** | Valve port · *Valve port* setpoint · the valve picture (tap a port to turn the valve) |

- **Purge** primes the reagent line and the syringe: it draws from the reagent port and pushes to the waste port at the fill
  rate until the purge volume has gone through, so no air is left. Run it before the first dose of a reagent.
- **Dose** draws from the reagent port at the fill rate and pushes into the flask port at the dose rate, refilling as
  often as needed (a 2 mL dose with a 0.5 mL syringe = 4 strokes).
- Each is **one command string** the pump runs by itself: `B<from>V<fill>A<n>M200B<to>V<push>A0M200` per stroke, full
  strokes inside `g…G<n>` (p. 30), then a part stroke. The switch turns itself off when the pump is idle again.
  Switching it off sends `TR`. `G0` would loop forever and is never sent (tested).
- Both need Drive on (initialized) and an empty syringe (*Empty to waste* does that), and refuse while another job or move runs.
- **Syringe size must be entered** (Safety → Ports and syringe): the pump cannot report it. Until then nothing moves
  and volumes show —. Our bench syringe is 0.5 mL (500 µL), which runs 0.05–60 mL/min.
- The rate and volume limits are choices for the reaction, not pump settings; set them per reaction.

## Safety rules

| Rule | Trips when | Default | Turns off |
| --- | --- | --- | --- |
| Ports and syringe *(always on)* | waste or reagent port = flask port, or a port beyond the valve's count. Holds the syringe size and port numbers the module uses; warns while the syringe size is not set | not set, flask 1, reagent 2, waste 6, 6 ports | drive, dose, purge |
| Pump error *(always on)* | the pump reports an overload or failure (errors 1, 9, 10, 12): once when it appears; then it waits for an initialization | — | drive, dose, purge |
| Status reading *(always on, runs while silent)* | no status for 5 s with the drive on (the stop repeats every 5 s until the pump takes it) | 5 s | drive, dose, purge |
| Max rate into flask | pushing into the flask faster than the limit (the pump's speed, or the rate measured from the plunger + 25 %) | on, 5 mL/min | drive, dose, purge |
| Volume limit | Added to flask reaches the maximum (Reset sets it back to 0) | off (5 mL) | drive, dose, purge |
| Dose only while stirring *(with stirrer)* | dosing into the flask while nothing on the page stirs, for N s | 5 s | drive, dose, purge |

## Still to check on the bench

See [`notes.md`](../../../docs/manuals/aiiboom-sp30/notes.md): pinout, DIP layout, OEM framing and the REPEAT bit,
whether the reply to `TR` carries a standing overload, whether `?2` reports the speed set by `V`, whether `B<n>`
works on the 6-port head, the reply time, and what the status shows while initializing.
