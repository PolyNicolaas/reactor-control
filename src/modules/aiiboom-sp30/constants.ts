// The pump's fixed numbers, shared by the module and its safety rules (SP30-Sn manual pages).

/** Increments per full stroke in step mode N0 (p. 22). The app always initializes in N0. */
export const STROKE = 3000;
/** Speed pulses (V) per full stroke, the same in N0 and N2 (p. 22; FlowPro profile, bench-measured). */
export const PULSES_PER_STROKE = 12000;
/** Speed range in pulses per second (V, p. 26). */
export const V_MIN = 5;
export const V_MAX = 6000;
