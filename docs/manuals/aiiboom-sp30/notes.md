# Aiiboom SP30-S6-01 syringe pump — notes

**Our unit:** Aiiboom SP30-S6-01, P/N 806010005, LOT 25100901#01, "Plunger Pump: 30mm syringe pump with shear valve".
Product page: <https://www.aiiboom.com/syringe-pumps/1081.html> (30 mm stroke, 6 ports, ceramic valve, 1/4-28 UNF,
500 kPa, RS232/RS485/CAN, 24 V DC).
**Module:** [`src/modules/aiiboom-sp30/`](../../../src/modules/aiiboom-sp30/) · protocol [`src/core/keyto.ts`](../../../src/core/keyto.ts)

## Sources

1. **The maker's manual (main source from 2026-12-09):** `SP30-Sn_English_Manual.pdf` — Aiiboom, "SP30-Sn Series
   Manual", V1.0 DRAFT, 2026.08, English, 33 pages. Sent by Aiiboom to Nicolaas; **not in this repository** (not
   published by the maker). **SHA-256:** `777dd1ed5da2ac383955135e2747b59876171afe83a08f74abfd8a2fc7bf8f84`.
   Cited as **"p."**; its printed page numbers are the PDF pages.
2. **The maker's app:** `FlowPro_v0.1.zip` (Aiiboom's Windows control app, sent with the manual), profile
   `_internal/profiles/syringe_pump/aiiboom_sp30.json` and `_internal/fluid_modules/syringe.py`. Its notes record
   the maker's bench tests (speed per stroke, Z before N). Cited as **"FlowPro"**. **SHA-256 (zip):**
   `d9125725bd1b861553d9e30f33f4a119a3eb4c8e109935cb67e97e0d80a85700`. Not in this repository.
3. **Keyto 5A33 manual (used before the maker's arrived):** `Keyto-5A33-Syringe-Pump-Operating-Manual.pdf` —
   Shenzhen Keyto Fluid Technology, "5A33 Series Syringe Pump Operator's Manual", G-5AXX-007 v1.3, 2023-09-21.
   **Source:** <https://en.keyto.com/uploads/file/20250813/129a7608c1aea6220a35a9412bfc9b55.pdf>
   **SHA-256:** `e91c31a658c440e01850a85762d7de1b63364077852c18348d1128bc954377c4`. Same Cavro-style command set;
   cited as **"Keyto p."** (PDF pages) only where the SP30 manual says nothing (REPEAT bit, 255-byte strings,
   protocol lock, back pressure, the Q&A).

## Where the SP30 differs from the Keyto manual (and what the app changed, D70)

| Topic | Keyto 5A33 | SP30-Sn (maker) | App |
| --- | --- | --- | --- |
| Speed unit | V in increments/s, 3000 per stroke | V in pulses/s, **12,000 pulses per stroke** in N0 and N2 (p. 22: "pulses per second remains unchanged between the two modes"; FlowPro bench: 1 mL syringe, V800, full stroke in 15 s) | D70 used 12,000. **D71: back to 3000 in N0** — with 12,000 the pump ran about 4× faster than set on the bench, and FlowPro measured 12,000 in N2 only ("earlier timings were made before the pump accepted N2"). Speed check on the card shows the measured factor |
| Initialization order | `N` any time | the pump refuses `N` before it is initialized (FlowPro bench note: "Z must come before N") | Drive on sends `Z<f>,0,<waste>N0R` (was `N0Z…`) |
| Plunger position | `?0` | `?` (absolute) and `?4` (actual) (p. 21); `?0` is not a report command | polled with `?`. Our pump answered `?0` with 96 after emptying, which blocked Purge ("still holds 0.016 mL") |
| Error 8 | — | valve command failed (p. 32) | a Pump error stop, like the overloads |
| Error 15 | pump busy | "command overflow" (p. 32) | text says both |
| OEM sequence byte | 0x30 + REP + SQ0–2 | "Fixed 31" (p. 14) | still cycles SQ with REPEAT; the bench pump accepts it. Check |
| Firmware query | `?23` → `231227106` | `?23` firmware, `&` firmware version (p. 21) | `?23` (bench: `SP30SXH0.3V1.2.2_STD_6`) |
| Address | DIP bits | rotary dial 0–E = address 1–15, F = self-test (p. 9) | unchanged (bench ✓) |
| Speed range | 30 mm in 1.2 s to 20 min | V 5–6000 pulses/s (p. 26): a stroke in 2 s to 40 min | rate ranges per syringe in N0: 0.1 × to 120 × the syringe size per minute (0.05–60 mL/min on 0.5 mL), D71 |

## Key facts

Pages: "p." = SP30-Sn manual, "Keyto p." = Keyto 5A33 PDF page.

| Topic | Fact | Page |
| --- | --- | --- |
| Stroke | 30 mm; 3000 increments (N0), 24000 (N2) | p. 3, 22 |
| Speed | V 5–6000 pulses/s, default 1400; 12,000 pulses per full stroke per the manual and FlowPro (measured in N2); in N0 our pump moves V increments/s, 3000 per stroke (bench, D71); start speed v 50–1000 (900), cutoff c 50–2700 (900), v < c < V; ramp L0–20 (8) | p. 22, 26; FlowPro |
| Dead volume `k` | after initializing, the plunger travels down k increments (N0 0–254, default 80; N2 0–2032, 640) so the plunger face is not pressed into the top; takes effect at the next Z | p. 27; FlowPro |
| Backlash `K` | after an aspiration the plunger travels back up K increments (N0 0–127, N2 0–1023); query `?12` | p. 27 |
| Init force | Z0 full (> 1 mL syringes), Z1 half (250, 500 µL), Z2 one third (50, 100 µL), at 600 pulses/s; Z10–40 full force at an S-table speed | p. 23 |
| Valve | rotary shear valve; Z numbers ports clockwise, Y counterclockwise; `B<n>` = shortest path, `I<n>` clockwise, `O<n>` counterclockwise | p. 6, 23, 28 |
| Valve time | about 1 s per turn | FlowPro (timing.valve_s) |
| Multi-pump | RS-485 chain: switch U6 ON on the first pump, OFF on the others; each pump on its own supply | p. 11–12 |
| Syringes | 50 µL, 100 µL, 250 µL, 500 µL, 1.0, 2.5, 5.0 mL | p. 3, 7 |
| Run time | 1.2–9600 s per stroke (matches neither 3000 nor 12,000 per stroke at V 5–6000: 0.5–600 s or 2–2400 s; ask Aiiboom) | p. 3 |
| Power | 24 V DC ± 10 %, 2 A, through the DA-15 | p. 3 |
| Connector | DA-15: 1 = 24 V, 2 = RS-232 TxD, 3 = RS-232 RxD, 4 = reserved, 5 = CAN H, 6 = CAN L, 7–8 = TTL in 1–2, 9–10 = GND, 11 = RS-485 A (+), 12 = RS-485 B (−), 13–15 = TTL out 1–3 (bench ✓) | p. 8 |
| RS-232 to DB9 | pump 2 → DB9 2, pump 3 → DB9 3, pump 10 → DB9 5 | Keyto 15 |
| Power-down | connect/disconnect pumps and the DB15 with the power off | Keyto 9, 10 |
| Address switch | ours is a 16-position rotary dial (the Keyto has 8 DIP bits with the terminators); the SP30 terminator is switch U6 | p. 9, 11; Keyto 11 |
| Address | dial 0–E = address 1–15 (0x31 "1" … 0x3F "?"); F = self-test; `_` (0x5F) = all pumps | p. 9 |
| Baud | serial 9600 (default) … 115200, set with U41–U49, takes effect after restart | p. 13, 22 |
| Serial format | 8 data bits, no parity, 1 stop | p. 13–14 |
| Protocols | DT (ASCII, no checksum), OEM (sequence + XOR checksum), CAN / CAN FD; 15 addresses | p. 3, 13–17 |
| DT frame | `/` · address · command · CR → `/0` · status · data · ETX CR LF | p. 13 |
| OEM frame | STX · address · sequence · command · ETX · XOR → STX · `0` · status · data · ETX · XOR | p. 14 |
| Sequence byte | Keyto: 0x30 · REP (bit 3) · SQ2–SQ0, REP = 1 with the same SQ is not executed again. SP30: "Fixed 31" | Keyto 20; p. 14 |
| Status byte | bits 7,6,4 = 0,1,0; bit 5 = 1 idle / 0 busy; bits 3–0 = error code | p. 31–32 |
| Errors | 1 init, 2 command, 3 operand, 4 sequence, 6 EEPROM, 7 not initialized, 8 valve command failed, 9 plunger overload, 10 valve overload, 11 plunger move not allowed, 15 command overflow | p. 31–32 |
| Execution | every command except queries ends with R (p. 18, 29); strings ≤ 255 bytes; initialize before moving | p. 18; Keyto 22 |
| Busy | a move sent while moving = error 15; poll Q until idle before the next move | Keyto 38, 44 |
| Protocol lock | Keyto: locks to the first protocol heard after power-up. Our SP30 did not (bench) | Keyto 43 |
| Recommended | OEM on serial, one question one answer, ≥ 10 ms between frames | Keyto 43 |
| Speed reset | L, v, V, S, c return to defaults on initialization and restart | Keyto 27, 44 |
| Back pressure | long or narrow tubing at a high rate can exceed the valve's pressure rating (−100 to 500 kPa) | Keyto 28; p. 3 |

## Commands

| Command | Function (manual) | Used by app | Status |
| --- | --- | --- | --- |
| `Z<f>,<in>,<out>` | initialize plunger and valve clockwise; f force 0/1/2; out = output port the syringe is emptied to | **Drive on**, first | manual (p. 23) |
| `N0` | step mode: 3000 increments/stroke; refused before Z (FlowPro) | **Drive on**, after Z: `Z0,0,6N0R` by default | manual (p. 22) |
| `T` | terminate plunger move, loop, delay; a valve turn finishes first | **Drive off, Stop all, safety stops** (`TR`) | manual (p. 31) |
| `V<n>` | top speed 5–6000, default 1400; in N0 increments/s (3000 per stroke, D71) | sent before every move, from Fill rate / Dose rate | manual (p. 26) |
| `A<n>` | plunger to absolute position 0–3000 | **Syringe volume** setpoint, jobs, Empty | manual (p. 24) |
| `B<n>` | valve to port n by the shortest path | **Valve port** setpoint, jobs, Empty | manual (p. 28) |
| `Q` | status: busy 0x40 / idle 0x60 + error | polled every cycle | manual (p. 31) |
| `?` | absolute plunger position | polled every cycle (was `?0` before D70) | manual (p. 21) |
| `?4` | actual plunger position | not used; compare with `?` on the bench | manual (p. 21) |
| `?2` | top speed (V) | read-back: Pump speed | manual (p. 21) |
| `?6` | valve port | polled every cycle; read-back of Valve port | manual (p. 21) |
| `?23` | firmware | identify on connect (bench ✓: `SP30SXH0.3V1.2.2_STD_6`) | manual (p. 21) |
| `?24` | dead volume increment (k) | not used; read on the bench | manual (p. 21) |
| `?28` | step mode (N) | every 10 polls | manual (p. 21) |
| `g`, `G<n>` | loop start, repeat n times (1–4294967295), nestable 30 deep | Dose and Purge: full strokes in one loop; G0 never sent | manual (p. 29) |
| `M<n>` | delay n ms | 200 ms after every plunger move in a job; 1500 ms in Empty | manual (p. 30) |
| `?76` | report pump configuration | not used; try on the bench | manual (p. 21) |
| `I`, `O`, `E`, `P`, `D`, `a/p/d`, `Y`, `W`, `w`, `K`, `k`, `L`, `v`, `c`, `S`, `U`, `X`, `H`, `J`, `&`, `?1`–`?29` | see manual | bench terminal only | manual (p. 18–31) |

Status: `manual` = documented, untested · `bench ✓ <date>, fw <version>` = tried on our unit · `differs` = explain.

## Questions

- [x] DB15 pinout for power and RS-485: as Keyto (bench 2026-12-09), and as the SP30 manual (p. 8).
- [x] Address: rotary switch, position 0 = address 1 (bench 2026-12-09). F = self-test? (not tried)
- [x] OEM framing and checksum (bench 2026-12-09). [ ] REPEAT bit.
- [ ] Does the reply to `TR` carry a standing overload error (the app accepts any status for T)?
- [ ] Status while initializing: busy throughout? Error 7 before the first initialization? (Not in the `?23` reply: 0x60.)
- [ ] `?2` after `V`: pulses/s as written?
- [ ] Speed (D71): 0.5 mL at 1 mL/min (V100) takes 30 s for a full stroke, and Speed check reads ×1.00? (With D70's 12,000 the pump ran about 4× faster than set, user, 2026-12-09.)
- [ ] Ask Aiiboom: is V in N0 increments/s (3000 per stroke)? The manual says pulses per second are the same in N0 and N2.
- [ ] `?` reads 0 after `Z` and after `A0` (not 96 as `?0` did); what do `?4` and `?24` report?
- [ ] Does the pump take `Z…N0R` in one string after power-up, and `?28` read 0?
- [ ] OEM sequence: the manual says "Fixed 31"; the app cycles SQ (0x31–0x37) and uses REPEAT. Works so far.
- [ ] `B<n>` on the 6-port head; port numbering after `Z` with output port 6.
- [ ] Reply time (the app waits 400 ms).
- [ ] Port order on the head: is port 1 the left-most on the arc (as the valve picture draws it)? Turn to port 1 and look.
- [ ] Loops `g…G<n>` and `M200` inside one string, and does `?` update during a looped job?
- [ ] What does `?76` report?
- [x] Syringe on the bench: 500 µL (barrel), 2026-12-09.
- [ ] Is the 120 Ω RS-485 terminator on from the factory? (The SP30 manual names switch U6 for the first pump of a chain, p. 11.)

## Bench log

_Add dated entries: date, firmware (`?23`), command, exact reply, conclusion._

**2026-12-09** — Raspberry Pi (hephaestus), USB–RS-485 adapter on /dev/ttyUSB0. Pump powered on DB15 pin 1 (+24 V) and
9/10 (GND), RS-485 on 11 (A) and 12 (B), as the Keyto table: LED **blinks green** (normal). Address set with a
**rotary switch** (the Keyto pump has DIP switches) at **0**. One `?23` (firmware query, moves nothing) per framing:

| Baud | Framing | Sent | Reply |
| --- | --- | --- | --- |
| 9600 | OEM | `02 31 31 3F 32 33 03 3F` | `FF 02 30 60 53 50 33 30 53 58 48 30 2E 33 56 31 2E 32 2E 32 5F 53 54 44 5F 36 03 2D` = status 0x60 (idle, no error), `SP30SXH0.3V1.2.2_STD_6`, checksum correct |
| 9600 | DT | `/1?23\r` | `/0` `` ` `` `SP30SXH0.3V1.2.2_STD_6` ETX CR LF |
| 38400 | both | | no reply |

Conclusions: pinout for power and RS-485 ✓; rotary position 0 = address 1 ✓; 9600 8N1 ✓; OEM framing and checksum ✓;
firmware **SP30SXH0.3V1.2.2_STD_6**. Differs: a stray `FF` before the OEM reply (the transport skips bytes before
STX); the pump answered DT right after OEM, so it did **not** lock to the first protocol (p. 43 says it would);
status 0x60 with no error 7 before any initialization — so "not initialized" may not show in Q on this pump
(then the app's *power-cycled → Drive off* check, which relies on error 7, does not fire; to check).

**2026-12-09 (later)** — 500 µL syringe fitted, Drive on, then Purge refused: "The syringe still holds 0.016 mL",
i.e. `?0` read **96** with the plunger at the top. Conclusion after the maker's manual arrived: `?0` is not a
report command on the SP30 (position is `?`, p. 21). D70 polls `?`. To confirm on the bench (Questions above).

**2026-12-09 (D70 on the pump)** — with V from 12,000 per stroke, doses ran "way faster than expected" (user). That
fits V counting 3000 per stroke in N0 (4× fast). D71 goes back to 3000 for N0 and adds the card's Speed check
(measured ÷ set). To confirm with a timed stroke.
