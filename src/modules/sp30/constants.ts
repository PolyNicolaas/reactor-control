// The pump's fixed numbers, shared by the module and its safety rules (SP30-Sn manual pages).

/** Increments per full stroke in step mode N0 (p. 22). The app always initializes in N0. */
export const STROKE = 3000;
/**
 * Speed pulses (V) per full stroke in N0, the mode the app uses: V counts position increments, 3000 per stroke
 * (D71). Bench 2026-12-09: with 12,000 (D70) the pump ran about 4× faster than set. The manual gives
 * 12,000 for both modes (p. 22), which does not hold for N0 on our pump. The card's speed check
 * (measured plunger speed ÷ set rate) shows on every move whether this number is right.
 */
export const PULSES_PER_STROKE = 3000;
/** Speed pulses per full stroke in N2 (24000 microsteps): the manual's number (p. 22), not checked on our pump. Only the simulator uses it. */
export const PULSES_PER_STROKE_N2 = 12000;
/** Speed range in pulses per second (V, p. 26). */
export const V_MIN = 5;
export const V_MAX = 6000;
