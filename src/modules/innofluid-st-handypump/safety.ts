import type { ModuleSafety } from '../../core/types';
import { noStirring, runReading, volumeLimit } from '../shared/innofluid/pumpSafety';

// Safety rules owned by the ST-HandyPump module (they stop this pump). The rules themselves are shared
// with the LabV1 module (../shared/innofluid/pumpSafety.ts). What is particular here: the pump has two
// switches, Pump (runs until stopped) and Dose (a volume, timed by the app), and every rule ends both.

const BOTH = ['run', 'dose'];

export const handyPumpSafety: ModuleSafety = {
  historyS: 0, // these rules need only the latest poll (runReading keeps its own clock)
  rules: [
    { ...runReading, switches: BOTH },
    volumeLimit([], ' This pump only knows its speed, so the app turns turns into millilitres with "mL per turn" (Tubing). Liquid pulled back out with the pump reversed is not subtracted.', BOTH),
    { ...noStirring, switches: BOTH },
  ],
};
