import type { App } from '../../core/app';
import type { DeviceInstance } from '../../core/device';
import { h, toast } from '../dom';

// A live picture of a peristaltic pump head: the rotor with its rollers, the tube over it, and what is at each end.
// - The rotor turns, and the liquid moves, the way the pump reports (slower than life at high speed, so the
//   direction can be seen); still when the pump stands still. Arrows show the direction without the animation.
// - The user says which end goes to the flask; "Reverse" turns the pump round (only while it stands still).
// - The line underneath says in words what is happening: the plan, the dose going on, the wait for the next one.
// It reads only the snapshot, so any module with `running` and `speed` readings and `dir` (1 = clockwise) and
// `flaskSide` (1 = right) setpoints can use it; the dose readings and setpoints are optional.

const NS = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) el.append(k);
  return el;
}

const CX = 160;
const CY = 92;
const R = 46; // centre line of the tube over the rotor
const ROLLER_R = 30; // centres of the rollers
const END_Y = 150;
/** From the left vessel, up to the rotor, over the top of it, and down to the right vessel. */
const TUBE = `M40,${END_Y} V${CY + 14} Q40,${CY} 54,${CY} H${CX - R} A${R},${R} 0 0 1 ${CX + R},${CY} H266 Q280,${CY} 280,${CY + 14} V${END_Y}`;

const BOTTLE = 'M-9,-22 h18 v10 q11,4 11,14 v24 q0,6 -6,6 h-28 q-6,0 -6,-6 v-24 q0,-10 11,-14 z';
const FLASK = 'M-8,-22 h16 v14 a22,22 0 1 1 -16,0 z';

const clock = (secs: number) => {
  const t = Math.ceil(secs);
  const m = Math.floor(t / 60);
  return t >= 3600 ? `${Math.floor(m / 60)} h ${m % 60} min` : t >= 60 ? `${m} min ${t % 60} s` : `${t} s`;
};
const num = (v: number, d = 2) => String(Number(v.toFixed(d)));

export function peristalticHeadView(app: App, dev: DeviceInstance): { el: HTMLElement; update: () => void } {
  const rotor = s('g', { class: 'head-rotor' },
    s('circle', { cx: 0, cy: 0, r: 22, class: 'head-hub' }),
    ...[0, 120, 240].map((deg) => {
      const a = ((deg - 90) * Math.PI) / 180;
      return s('g', {},
        s('line', { x1: 0, y1: 0, x2: ROLLER_R * Math.cos(a), y2: ROLLER_R * Math.sin(a), class: 'head-arm' }),
        s('circle', { cx: ROLLER_R * Math.cos(a), cy: ROLLER_R * Math.sin(a), r: 11, class: 'head-roller' }));
    }),
    s('circle', { cx: 0, cy: 0, r: 5, class: 'head-axle' }));
  const liquid = s('path', { d: TUBE, class: 'head-liquid' });
  // One arrow on each side, pointing the way the liquid goes.
  const arrows = [78, 242].map((x) => s('path', { class: 'head-arrow', d: 'M-8,-7 L8,0 L-8,7 Z', 'data-x': x }));
  const vessel = (x: number) => {
    const shape = s('path', { class: 'head-vessel', d: '' });
    const text = s('text', { x: 0, y: 50, class: 'head-label' });
    return { g: s('g', { transform: `translate(${x},${END_Y + 6})` }, shape, text), shape, text };
  };
  const left = vessel(40);
  const right = vessel(280);
  const turnText = s('text', { x: CX, y: CY + 66, class: 'head-turn' });
  const svg = s('svg', { viewBox: '0 20 320 194', class: 'head-svg', role: 'img' },
    s('rect', { x: CX - 62, y: 30, width: 124, height: 110, rx: 14, class: 'head-body' }),
    s('path', { d: TUBE, class: 'head-tube' }),
    liquid,
    s('g', { transform: `translate(${CX},${CY})` }, rotor),
    ...arrows, left.g, right.g, turnText);

  const ask = h('p', { class: 'head-ask' }, 'Which end of the tube goes to the flask?');
  const button = (label: string, act: () => Promise<void>) => h('button', {
    type: 'button', class: 'small',
    onclick: async () => {
      try {
        await act();
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    },
  }, label) as HTMLButtonElement;
  const setSide = async (side: number) => {
    const { doseState, running } = dev.snapshot.values;
    if (doseState || running === 1) throw new Error('Stop the pump (and end the dose) before changing which end is the flask.');
    await dev.setSetpoint('flaskSide', side);
    app.change(`${dev.label}: the ${side ? 'right' : 'left'} tube end goes to the flask`);
    update();
  };
  const leftBtn = button('Left end', () => setSide(0));
  const rightBtn = button('Right end', () => setSide(1));
  const swapBtn = button('Swap tube ends', () => setSide(dev.snapshot.setpoints.flaskSide === 1 ? 0 : 1));
  swapBtn.title = 'Press this if the liquid really goes the other way than the picture shows, or after moving the tube';
  const dirBtn = button('Reverse', async () => {
    const into = intoFlask();
    const to = dev.snapshot.setpoints.dir === 1 ? 0 : 1;
    if (into && !confirm('Reverse the pump? It will then pull liquid OUT of the flask, back towards the reagent. Doses are refused until you turn it back.')) return;
    await dev.setSetpoint('dir', to);
    app.change(`${dev.label}: direction set to ${to ? 'clockwise' : 'counter-clockwise'}${into === undefined ? '' : into ? ' (out of the flask)' : ' (into the flask)'}`);
  });
  const caption = h('p', { class: 'valve-caption', 'aria-live': 'off' });
  const el = h('figure', { class: 'valve-view head-view' }, svg as unknown as HTMLElement, caption, ask, h('div', { class: 'head-buttons' }, leftBtn, rightBtn, dirBtn, swapBtn));

  function intoFlask(): boolean | undefined {
    const { dir, flaskSide } = dev.snapshot.setpoints;
    return dir === undefined || flaskSide === undefined ? undefined : (dir === 1) === (flaskSide === 1);
  }

  /** What the settings on the card add up to, before a dose is started. */
  function plan(): string {
    const { dose, doseRate, mlPerRev, doses = 1, interval } = dev.snapshot.setpoints;
    if (dose === undefined || doseRate === undefined || mlPerRev === undefined) return '';
    const one = `${num(dose)} mL at ${num(doseRate, 3)} mL/min takes ${clock((dose / doseRate) * 60)} at ${num(doseRate / mlPerRev, 1)} rpm`;
    if (doses <= 1) return one;
    if (interval === undefined) return `${one}. Set how often to give it`;
    return `${one}; ${doses} times, one every ${num(interval, 1)} min: ${num(dose * doses)} mL in ${clock((doses - 1) * interval * 60 + (dose / doseRate) * 60)}`;
  }

  function update() {
    const v = dev.snapshot.values;
    const sp = dev.snapshot.setpoints;
    const into = intoFlask();
    const cw = sp.dir === undefined ? undefined : sp.dir === 1;
    const rpm = dev.connected && v.running === 1 ? v.speed ?? 0 : 0;
    const turning = rpm > 0 && cw !== undefined;
    // Ends: bottle and flask, or question marks until the user has chosen.
    for (const [end, side] of [[left, 0], [right, 1]] as const) {
      const flask = sp.flaskSide === undefined ? undefined : sp.flaskSide === side;
      end.shape.setAttribute('d', flask ? FLASK : BOTTLE);
      end.text.textContent = flask === undefined ? '?' : flask ? 'Flask' : 'Reagent';
      end.g.setAttribute('class', flask === undefined ? 'head-end' : flask ? 'head-end role-flask' : 'head-end role-reagent');
    }
    // Clockwise over the top moves the liquid left to right.
    svg.classList.toggle('is-turning', turning);
    svg.classList.toggle('is-ccw', cw === false);
    svg.classList.toggle('is-out', into === false);
    // Real speed up to 40 rpm, slower than life above it; restarted only when it changes.
    const turn = turning ? `${(60 / Math.min(40, Math.max(2, rpm))).toFixed(2)}s` : '';
    if (svg.style.getPropertyValue('--turn') !== turn) svg.style.setProperty('--turn', turn);
    for (const a of arrows) {
      a.setAttribute('transform', `translate(${a.dataset.x},${CY}) rotate(${cw === false ? 180 : 0})`);
      a.style.display = cw === undefined ? 'none' : '';
    }
    turnText.textContent = cw === undefined ? 'Direction not read yet' : `${cw ? '↻ clockwise' : '↺ counter-clockwise'}${turning ? ` · ${num(rpm, 1)} rpm` : ' · stopped'}`;

    const unset = sp.flaskSide === undefined;
    ask.hidden = leftBtn.hidden = rightBtn.hidden = !unset;
    dirBtn.hidden = swapBtn.hidden = unset;
    dirBtn.textContent = into === false ? 'Pump into flask' : 'Reverse (out of flask)';
    const busy = v.running === 1 || v.doseState === 1 || v.doseState === 2;
    dirBtn.disabled = busy || !dev.connected || cw === undefined;
    swapBtn.disabled = v.running === 1 || !!v.doseState;
    dirBtn.title = busy ? 'Stop or pause the pump first' : '';

    const n = v.doseOf ?? sp.doses ?? 1;
    const which = n > 1 ? `Dose ${v.doseNo} of ${n}` : 'Dose';
    const inThis = `${num(v.thisDose ?? 0)} of ${num(sp.dose ?? 0)} mL`;
    let text: string;
    if (v.doseState === 1) text = `${which}: ${inThis} in${sp.dose !== undefined && v.flow ? ` · ${clock(Math.max(0, ((sp.dose - (v.thisDose ?? 0)) / Math.abs(v.flow)) * 60))} left` : ''}`;
    else if (v.doseState === 2) text = `${which} starts in ${clock(v.nextIn ?? 0)}`;
    else if (v.doseState === 3) {
      const why = v.pauseWhy === 2 ? 'the pump was stopped on its own key' : v.pauseWhy === 3 ? 'the pump was reversed on its own key' : '';
      text = `${which} paused at ${inThis}${why ? `: ${why}` : ''}. ${into === false ? 'The pump is reversed: press "Pump into flask", then Resume' : 'Press Resume to give the rest'}`;
    } else if (v.running === 1) text = into === undefined ? 'Pumping until you stop it' : into ? 'Pumping into the flask until you stop it' : 'Pulling liquid OUT of the flask until you stop it';
    else if (into === false) text = 'Reversed: would pull liquid out of the flask. Doses are refused';
    else text = plan();
    caption.textContent = text;
    caption.classList.toggle('is-warning', into === false || v.doseState === 3);
    svg.setAttribute('aria-label', `Pump head, ${turnText.textContent}${into === undefined ? '' : into ? ', reagent to flask' : ', flask to reagent'}`);
  }

  update();
  return { el, update };
}
