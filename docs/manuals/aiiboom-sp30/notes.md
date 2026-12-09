# Aiiboom SP30-S6-01 syringe pump — notes

**Our unit:** Aiiboom SP30-S6-01, P/N 806010005, LOT 25100901#01, "Plunger Pump: 30mm syringe pump with shear valve".
Product page: <https://www.aiiboom.com/syringe-pumps/1081.html> (30 mm stroke, 6 ports, ceramic valve, 1/4-28 UNF,
500 kPa, RS232/RS485/CAN, 24 V DC). **Aiiboom publishes no manual or protocol** (asked sales@aiiboom.com, 2026-12-08).

**Manual used instead (user's choice, 2026-12-09):** `Keyto-5A33-Syringe-Pump-Operating-Manual.pdf` — Shenzhen Keyto
Fluid Technology, "5A33 Series Syringe Pump Operator's Manual", G-5AXX-007 v1.3, 2023-09-21, English, 53 pages.
**Source:** <https://en.keyto.com/uploads/file/20250813/129a7608c1aea6220a35a9412bfc9b55.pdf>
**SHA-256:** `e91c31a658c440e01850a85762d7de1b63364077852c18348d1128bc954377c4`
**Module:** [`src/modules/aiiboom-sp30/`](../../../src/modules/aiiboom-sp30/) · protocol [`src/core/keyto.ts`](../../../src/core/keyto.ts)

Pages are **PDF pages** (the printed page numbers are 4 lower from p. 5 on).

## Key facts

| Topic | Fact | Page |
| --- | --- | --- |
| Stroke | 30 mm; 3000 increments (N0), 24000 (N1/N2); 1 increment = 0.01 mm in N0 | 5, 6 |
| Syringes | 50 µL, 100 µL, 250 µL, 500 µL, 1.0, 2.5, 5.0 mL | 5, 6 |
| Speed | 30 mm in 1.2 s to 30 mm in 20 min | 5 |
| Power | 24 V DC, ≥ 2.0 A, through the DB15; one supply per two pumps | 10 |
| Connector | DB15: 1 = 24 V, 2 = RS-232 TXD, 3 = RS-232 RXD, 4 = n/c, 5 = CAN H, 6 = CAN L, 7–8 = AUXIN1–2, 9–10 = GND, 11 = RS-485 A, 12 = RS-485 B, 13–15 = AUXOUT1–3 | 10 |
| RS-232 to DB9 | pump 2 → DB9 2, pump 3 → DB9 3, pump 10 → DB9 5 | 15 |
| Power-down | connect/disconnect pumps and the DB15 with the power off | 9, 10 |
| DIP switch | 8 bits; 1 = CAN 120 Ω, 2 = RS-485 120 Ω, 3–4 reserved, 5–8 = address bit3…bit0 | 11 |
| Address | DIP position + 1 = address 1–15 (0x31 "1" … 0x3F "?"); position F = power-on self-test | 11–12 |
| Baud | serial 9600 (default) or 38400; CAN 100K (default) … 1M | 9, 15 |
| Serial format | DT and OEM: no parity bit; 8 data bits implied (8-bit status/checksum bytes) | 17 |
| Protocols | DT (ASCII, no checksum), OEM (sequence + XOR checksum), CAN standard, CAN extended; up to 15 pumps per link | 17–18 |
| DT frame | `/` · address · command · CR → `/0` · status · data · ETX CR LF | 18 |
| OEM frame | STX · address · sequence · command · ETX · XOR → STX · `0` · status · data · ETX · XOR | 19–20 |
| Sequence byte | 0x30 · REP (bit 3) · SQ2–SQ0; REP = 1 with the same SQ is not executed again | 20 |
| Status byte | bits 7,6,4 = 0,1,0; bit 5 = 1 idle / 0 busy; bits 3–0 = error code | 18–19 |
| Errors | 1 init, 2 command, 3 operand, 4 sequence, 6 NV memory, 7 not initialized, 9 plunger overload, 10 valve overload, 11 plunger move not allowed, 12 internal, 15 command overflow | 18–19, 44 |
| Execution | every command except queries ends with R; strings ≤ 255 bytes; initialize before moving | 22 |
| Busy | a move sent while moving = error 15; poll Q until idle before the next move | 38, 44 |
| Protocol lock | the pump locks to the protocol it first hears after power-up | 43 |
| Recommended | OEM on serial, one question one answer, ≥ 10 ms between frames | 43 |
| Speed reset | L, v, V, S, c return to defaults on initialization and restart | 27, 44 |
| Back pressure | long or narrow tubing at a high rate can exceed the valve's pressure rating | 28 |

## Commands

| Command | Function (manual) | Used by app | Status |
| --- | --- | --- | --- |
| `N0` | step mode: 3000 increments/stroke | in the Drive-on string | manual (p. 22) |
| `Z<f>,<in>,<out>` | initialize valve and plunger clockwise; f force 0/1/2; out = output port the syringe is emptied to | **Drive on** (`N0Z0,0,6R` by default) | manual (p. 24) |
| `T` | terminate plunger move, loop, delay; may lose steps | **Drive off, Stop all, safety stops** (`TR`) | manual (p. 31) |
| `V<n>` | max speed, 5–6000 increments/s, default 1400 | **Rate** setpoint; sent before every move | manual (p. 28) |
| `A<n>` | plunger to absolute position 0–3000 | **Syringe volume** setpoint | manual (p. 27) |
| `B<n>` | valve to port n by the optimal path | **Valve port** setpoint | manual (p. 26) |
| `Q` | status (same as ?29) | polled every cycle | manual (p. 33) |
| `?0` | absolute plunger position | polled every cycle | manual (p. 32) |
| `?2` | max speed (V) | read-back of Rate | manual (p. 33) |
| `?6` | valve port | polled every cycle; read-back of Valve port | manual (p. 33) |
| `?23` | firmware version, e.g. `231227106` | identify on connect | manual (p. 33, 39) |
| `?28` | step mode (N) | every 10 polls | manual (p. 33) |
| `g`, `G<n>` | loop start, repeat n times (0–48000; **0 = forever**) | Dose and Purge: full strokes in one loop; G0 never sent | manual (p. 30) |
| `M<n>` | delay n ms (0–30000) "to reduce the pressure fluctuation" between a plunger move and a valve switch | 200 ms after every plunger move in a job | manual (p. 30) |
| `?76` | report pump configuration (format not given) | not used; try on the bench (may report valve type) | manual (p. 33) |
| `I`, `O`, `E`, `P`, `D`, `a/p/d`, `Y`, `W`, `w`, `z`, `K`, `k`, `L`, `v`, `c`, `S`, `U`, `G/g`, `M`, `H`, `J`, `!`, `s/e`, `>`/`<` | see manual | bench terminal only | manual (p. 22–33) |

Status: `manual` = documented, untested · `bench ✓ <date>, fw <version>` = tried on our unit · `differs` = explain.

## Questions

- [x] DB15 pinout for power and RS-485: as Keyto (bench 2026-12-09).
- [x] Address: rotary switch, position 0 = address 1 (bench 2026-12-09). F = self-test? (not tried)
- [x] OEM framing and checksum (bench 2026-12-09). [ ] REPEAT bit.
- [ ] Does the reply to `TR` carry a standing overload error (the app accepts any status for T)?
- [ ] Status while initializing: busy throughout? Error 7 before the first initialization? (Not in the `?23` reply: 0x60.)
- [ ] `?2` after `V`: increments/s as written?
- [ ] `B<n>` on the 6-port head; port numbering after `Z` with output port 6.
- [ ] Reply time (the app waits 400 ms).
- [ ] Port order on the head: is port 1 the left-most on the arc (as the valve picture draws it)? Turn to port 1 and look.
- [ ] Loops `g…G<n>` and `M200` inside one string, and does `?0` update during a looped job?
- [ ] What does `?76` report?
- [x] Syringe on the bench: 500 µL (barrel), 2026-12-09.
- [ ] Is the 120 Ω RS-485 terminator on from the factory?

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
