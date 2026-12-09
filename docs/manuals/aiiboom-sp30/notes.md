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
| `I`, `O`, `E`, `P`, `D`, `a/p/d`, `Y`, `W`, `w`, `z`, `K`, `k`, `L`, `v`, `c`, `S`, `U`, `G/g`, `M`, `H`, `J`, `!`, `s/e`, `>`/`<` | see manual | bench terminal only | manual (p. 22–33) |

Status: `manual` = documented, untested · `bench ✓ <date>, fw <version>` = tried on our unit · `differs` = explain.

## Questions

- [ ] Does the Aiiboom SP30 really use this DB15 pinout? (Ask Aiiboom; meter: are 9 and 10 joined, is 1 isolated from them?)
- [ ] DIP switch: same bits, same address table? Factory position?
- [ ] OEM protocol: framing, checksum and the REPEAT bit as described?
- [ ] Does the reply to `TR` carry a standing overload error (the app accepts any status for T)?
- [ ] Status while initializing: busy throughout? Error 7 before the first initialization, in Q and in other replies?
- [ ] `?2` after `V`: increments/s as written?
- [ ] `B<n>` on the 6-port head; port numbering after `Z` with output port 6.
- [ ] Reply time (the app waits 400 ms).
- [ ] Is the 120 Ω RS-485 terminator on from the factory?

## Bench log

_Add dated entries: date, firmware (`?23`), command, exact reply, conclusion._
