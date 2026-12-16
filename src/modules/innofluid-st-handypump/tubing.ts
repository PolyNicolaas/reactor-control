// Tubing for the HandyPump01 head and what one turn of the rotor moves through it.
// Source: the maker's flow table for HandyPump01 (docs/manuals/innofluid-st-handypump/notes.md, "Tubing"):
// water, 1.6 mm wall, mL per turn = top flow ÷ 300 rpm.

export interface Tubing { name: string; mm: number; mlPerRev: number }

export const TUBING: Tubing[] = [
  { name: '13#', mm: 0.8, mlPerRev: 10.03 / 300 },
  { name: '14#', mm: 1.6, mlPerRev: 56.09 / 300 },
  { name: '19#', mm: 2.4, mlPerRev: 111.17 / 300 },
  { name: '16#', mm: 3.1, mlPerRev: 190.76 / 300 },
  { name: '25#', mm: 4.8, mlPerRev: 365.69 / 300 },
];

/**
 * mL per turn for an inner diameter. The maker's own sizes give the table's value; a diameter in between is
 * interpolated (on log scales, as flow grows with a power of the diameter). A starting point: calibrate.
 */
export function mlPerRevFor(mm: number): number {
  const i = Math.min(TUBING.length - 2, Math.max(0, TUBING.findIndex((t) => t.mm >= mm) - 1));
  const [a, b] = [TUBING[i], TUBING[i + 1]];
  const f = Math.log(mm / a.mm) / Math.log(b.mm / a.mm);
  return Number((a.mlPerRev * (b.mlPerRev / a.mlPerRev) ** f).toFixed(4));
}
