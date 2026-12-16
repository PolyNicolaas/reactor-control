# Innofluid ST-HandyPump — notes

**Protocol sheet:** `Standard_RS485_Modbus_Communication_Protocol.pdf` — Innofluid Co., Ltd., "Standard MODBUS Communication Protocol", English, 5 pages, undated. Supplied by Nicolaas with the pump enquiry (2026-11-06), and sent again by the maker with the user manual (2026-12-09, same file, same hash). The user manual's communication section (p. 7) lists exactly what this sheet's three registers do (start/stop, direction, motor speed, read status), so it is the ST-HandyPump's sheet.
**SHA-256:** `eea37ad839130bec1e9e3ab2cbe0f899da79cba1fde3d78bdcbc8796414b7643`
**User manual:** `ST-HandyPump-User_Manual_EN.pdf` — Innofluid, "ST-HandyPump User's Manual", English, 16 pages (12 numbered), undated. Sent by the maker 2026-12-09; not in this repository. **SHA-256:** `ed82863105700daacaed6197b986635a7fe697612a699c4e3a9a12fbfc5f4e98`. Cited as "manual p." (its printed page numbers).
**Datasheet:** ST-HandyPump, Drifton A/S, 2023 — <https://www.drifton.eu/shop/8-basic-peristaltic-pumps/2569-st-handypump-peristaltic-pump/> (the PDF has no text layer; specs below are from the product page)
**Also received, not used:** `RS232_Communication_Command_Instruction_for_N_series.pdf` (Innofluid N series RS-232 character commands), SHA-256 `20d9ce53da34e6af7fe92e3a1c5e2ca24fdfd29d6c4006669f7a08450dceec48`. Not used: toggle commands (`q`, `h`), no acknowledgements, a status line pushed every second, one pump per port. The module uses RS-485 Modbus instead (D60).
**Module:** [`src/modules/innofluid-st-handypump/`](../../../src/modules/innofluid-st-handypump/)
**Wiring and adapter:** [`src/modules/shared/innofluid/RS485-ADAPTER.md`](../../../src/modules/shared/innofluid/RS485-ADAPTER.md)
**Our units:** 2 × ST-HandyPump with HandyPump01 heads, Elexan Scientific quote 2611051v1 (2026-11-05), lead time 3–4 weeks. Not on the bench yet.

## Key facts

| Topic | Fact | Source |
| --- | --- | --- |
| Drive | 57 closed-loop stepper; 0.1–300 rpm, 0.1 rpm steps (the product page's meta text says 350) | datasheet; manual p. 8 |
| Head | HandyPump01: 1 channel, 3 or 6 rollers | datasheet |
| Flow | 0.0033–365.69 mL/min per channel (water); 13# tubing 0.0033–10.03, 25# 0.1219–365.69 mL/min | datasheet, quote |
| Power | 100–240 V AC in, 24 V / 1.25 A adapter, < 75 W | datasheet |
| Interfaces | Modbus RTU on **RS-485** (15-pin external control) and on **USB** (Type-B on the pump, "USB printer cable"; use ≥ 9600 baud). Analog 0–5 V / 0–10 V / 4–20 mA; start/stop and direction inputs; run-status output | manual p. 3–8 |
| External control connector | 15 pins: 1 start/stop, 2 direction, 3 level-mode select, **4 RS-485 B (−)**, **5 RS-485 A (+)**, 6–8 analog in, 9 AGND, 10 isolated common, 11 POWER_GND, 12 OUT_RUN, 13 POWER_VDD, 14–15 internal isolated 5 V. **No RS-485 ground pin is named** | manual p. 3–4, 8 |
| Address | 1–32, set on the pump: with the pump **stopped**, press the knob, the address flashes bottom right, turn to change, press again to save | manual p. 3 |
| Level control mode | with pin 3 active, start/stop and direction **cannot be set by communication** (and the keys are off) | manual p. 5 |
| Keys | Start/Stop toggles; Reverse flips direction; EXT cycles analog modes; hold the knob while running = full speed (prime); back-suction 0–999° and timed dispensing 0–9999 s set by long-presses | manual p. 2–3 |
| Memory | "power-off memory" (settings kept) | manual p. 9 |
| Reset | holding EXT while switching on resets every setting | manual p. 3 |
| Plugs | connect or disconnect external-control plugs only with the power off | manual front page, p. 6 |
| Solvents | the head is not for organic solvents unless stated, or strongly corrosive liquids | manual p. 10 |
| Protocol | Modbus RTU | sheet p. 1 |
| Serial format | 9600 baud; 1 start, 8 data, 1 **even** parity, 1 stop bit; LSB first | sheet p. 1 |
| Address | 1–32; 0 = broadcast | sheet p. 1 |
| Function codes | 03 read holding registers, 06 write one register, 10 write a long/float (two registers) | sheet p. 1 |
| CRC | CRC-16, polynomial X¹⁶+X¹⁵+X²+1 (0xA001 reflected), init FFFF, low byte sent first | sheet p. 1, 4–5 |
| Integers | high byte first (1234H → 12 34) | sheet p. 1–2 |
| Floats | IEEE 754, **most significant byte first**: 8.9 → 41 0E 66 66; 58.8 → 42 6B 33 33. The float table on p. 3 labels the bytes "L1 L2 H1 H2", but both worked examples are big-endian; the module follows the examples | sheet p. 2, 3–4 |
| Framing | ≥ 3.5 character times of silence between frames; > 1.5 character gap inside a frame = frame discarded | sheet p. 2 |
| Bad address / bad CRC | No reply at all; the master needs a timeout | sheet p. 2 |
| Exceptions | function + 80H, then 01 illegal function, 02 illegal data address, 03 illegal data value, 06 pump busy | sheet p. 2–3 |
| Pump-side pins | 15-pin connector, pin 5 A+, pin 4 B− (no ground pin named) | manual p. 3–4, 8 |

## Tubing

HandyPump01 head, 1.6 mm wall, water ([Drifton product page](https://www.drifton.eu/shop/8-basic-peristaltic-pumps/2569-st-handypump-peristaltic-pump/), read 2026-12-15; the same table on other resellers' pages). mL per turn = top flow ÷ 300 rpm.

| Tubing | Inner diameter (mm) | Flow at 0.1–300 rpm (mL/min) | mL per turn |
| --- | --- | --- | --- |
| 13# | 0.8 | 0.0033–10.03 | 0.0334 |
| 14# | 1.6 | 0.0187–56.09 | 0.1870 |
| 19# | 2.4 | 0.0371–111.17 | 0.3706 |
| 16# | 3.1 | 0.0636–190.76 | 0.6359 |
| 25# | 4.8 | 0.1219–365.69 | 1.2190 |

Flow does not grow with the square of the diameter over this range, so the app uses these five points and interpolates between
them (`tubing.ts`). The tube runs over the top of the rotor and leaves the head on the left and the right (product photo), so
clockwise seen from the front should move liquid from left to right: **bench check below**.

## Registers

| Register (dec / hex) | Name | Values | Type | Used by app | Status |
| --- | --- | --- | --- | --- | --- |
| 1000 / 03E8 | Start/stop | 1 start, 0 stop | uint16 | switch **Pump** (`W1000=1`/`=0`), Stop all; read every poll as **running** (`R1000`) | write: manual; **read: not in the sheet — check** |
| 1001 / 03E9 | Direction | 1 clockwise, 0 counter-clockwise | uint16 | read every poll (`R1001`), recorded; identify read on connect; written by *Reverse* while the pump is stopped | read: **check** |
| 1002 / 03EA | Run speed | 0.1–600 rpm (drive: 300) | float | setpoint **Speed** (`WF1002=…`), read back (`RF1002`) | write: manual; read: **check** |

Worked examples (p. 3–4), all reproduced by `src/test/modbus.test.ts`: start `01 06 03 E8 00 01 C8 7A`; stop
`01 06 03 E8 00 00 09 BA`; clockwise `01 06 03 E9 00 01 99 BA`; 58.8 rpm `01 10 03 EA 00 02 04 42 6B 33 33 58 29`, echo
`01 10 03 EA 00 02 60 78`.

## How the app drives it (why)

- **No tubing or flow registers** in this sheet, so the pump only knows rpm. The app shows Flow = speed × **mL per turn**,
  filled in from the tubing's inner diameter (table above) and open to calibration (D76). With no tubing set it assumes the
  largest (1.22), so Dispensed reads high.
- **No volume register either** (timed dispensing exists only on the keypad, manual p. 2–3): the app times every dose itself
  with start, stop and speed. If the page, the Pi or the cable fails during a dose, the pump keeps turning.
- **Running is read, not assumed.** Every rule uses register 1000's reply as well as the card's switch. If the pump
  cannot be read (the sheet only shows writes), *Run reading* stops the pump after 10 s with it switched on —
  i.e. the module is not usable until the reads work. This is the first bench check.
- **Direction is written** (`W1001`) only when the user presses Reverse, with the pump stopped (D76).

## Bench checks

- [ ] Reply time: longest time from request to reply (the app waits 300 ms: raise `DEFAULT_TIMEOUT_MS` in `core/modbus.ts` if the pump is slower).
- [x] Pump-side pins: A+ pin 5, B− pin 4 of the 15-pin external control connector (manual p. 3–4, 8). [ ] Connector type (D-sub?) and whether the link needs a ground (no pin named; try A/B only first).
- [ ] Settings: the manual shows only the address (knob, pump stopped). Baud fixed at 9600? Does the pump answer while a setting screen is open?
- [ ] USB port: does it show up on the Pi as a serial port (which chip), at 9600 8E1? Then a HandyPump could skip the RS-485 adapter.
- [ ] `R1001`, `R1000`, `RF1002` answer (function 03 on these registers). **If not, the module needs another way to see "running" (D60).**
- [ ] Even parity works; if nothing answers with correct wiring, try 8N1 and note it.
- [ ] `R1000` turns `1` after Start on the keypad and `0` after Stop; how fast.
- [ ] Speed written above 300 rpm: exception 03 or clamped?
- [ ] Do address and speed survive a power cycle?
- [ ] Does broadcast (address 0) `W1000=0` stop both HandyPumps? (Not used by the app; useful to know.)
- [ ] mL per turn for the tubing we fit, each pump: set the diameter, dose 10 mL into a tared vial, weigh, correct *mL per turn*.
- [ ] Direction: with `R1001` = 1 the rotor turns clockwise seen from the front, and liquid leaves at the right end as on the card's picture. If not, *Swap tube ends*, and note it here.
- [ ] Does the pump take `W1001` while stopped, and does its own Reverse key show in `R1001`?
- [ ] Back-suction (pump setting, 0–999°) is 0: otherwise every stop, so every dose, draws a little back.
- [ ] Delay from Stop sent to the rotor standing still (a dose runs over by that much).

## Questions

- [x] Is the "Standard MODBUS" sheet the ST-HandyPump's map? Yes: the maker sent it with the HandyPump manual (2026-12-09), and the manual's communication section names the same three functions. Reads (function 03) are still not shown: bench check above.

## Bench log

_Add dated entries: date, firmware, command, exact reply, conclusion._
