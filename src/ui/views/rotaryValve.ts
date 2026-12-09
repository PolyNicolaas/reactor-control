import type { App } from '../../core/app';
import type { DeviceInstance } from '../../core/device';
import { h, toast } from '../dom';

// A live picture of a syringe pump's rotary valve (the SP30's 6-port head) and its syringe.
// - Ports on an arc over the top of the head, as on the SP30's 6-port valve (syringe underneath), numbered
//   left to right (clockwise) — the order is a bench check; each port named by its role from the unit's
//   settings (flask, reagent, waste).
// - The open path from the syringe to the current port, with an arrow for the way liquid moves now.
// - While a dose or purge runs, its route (reagent → syringe → flask or waste) is drawn under it.
// - Tap a port to turn the valve there (the flask port asks first). The pump refuses while it moves.
// It reads only the snapshot and the unit's settings, so any module with `port`, `portCount`, `volume`,
// `capacity` and `flow` readings, a `port` setpoint and flask/reagent/waste settings can use it.

const NS = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) el.append(k);
  return el;
}

const CX = 130;
const CY = 120;
const R = 66; // port ring
const LABEL_R = 98; // role labels

/** Ports spread over 210° across the top: port 1 on the left, just below level; the last on the right. */
const SPREAD = 210;
const at = (i: number, n: number, r: number) => {
  const deg = -SPREAD / 2 + (n > 1 ? (i * SPREAD) / (n - 1) : 0); // 0° = straight up, clockwise
  const a = (deg * Math.PI) / 180 - Math.PI / 2;
  return { x: CX + r * Math.cos(a), y: CY + r * Math.sin(a) };
};

export function rotaryValveView(app: App, dev: DeviceInstance): { el: HTMLElement; update: () => void } {
  const svg = s('svg', { viewBox: '-30 0 320 330', class: 'valve-svg', role: 'img' });
  const caption = h('p', { class: 'valve-caption', 'aria-live': 'polite' });
  const el = h('figure', { class: 'valve-view' }, svg as unknown as HTMLElement, caption);
  let drawnFor = '';
  let portEls: SVGGElement[] = [];
  let route: SVGPathElement;
  let open: SVGLineElement;
  let arrow: SVGPathElement;
  let liquid: SVGRectElement;
  let plunger: SVGRectElement;
  let fillText: SVGTextElement;

  const roles = () => {
    const set = dev.safetyValues();
    return { flask: set.flaskPort, reagent: set.reagentPort, waste: set.wastePort };
  };
  const roleOf = (p: number) => {
    const r = roles();
    return p === r.flask ? 'flask' : p === r.reagent ? 'reagent' : p === r.waste ? 'waste' : '';
  };
  const roleName: Record<string, string> = { flask: 'Flask', reagent: 'Reagent', waste: 'Waste' };

  async function turnTo(p: number) {
    const role = roleOf(p);
    if (role === 'flask' && !confirm(`Turn the valve to port ${p}, the flask? The syringe is then open to the reaction; nothing is pushed until you move the plunger.`)) return;
    try {
      await dev.setSetpoint('port', p);
      app.change(`${dev.label}: valve turned to port ${p}${role ? ` (${roleName[role].toLowerCase()})` : ''}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  /** Redraw the parts that depend on the port count and roles. */
  function build(n: number) {
    svg.replaceChildren();
    portEls = [];
    svg.append(
      s('title', {}, 'Valve and syringe'),
      // valve body
      s('circle', { cx: CX, cy: CY, r: R + 20, class: 'valve-body' }),
      // route of a running dose or purge, under everything else
      (route = s('path', { class: 'valve-route', d: '' })),
      (open = s('line', { class: 'valve-open', x1: CX, y1: CY, x2: CX, y2: CY })),
      (arrow = s('path', { class: 'valve-arrow', d: '' })),
      s('circle', { cx: CX, cy: CY, r: 12, class: 'valve-hub' }),
      // syringe under the valve: barrel, liquid, plunger
      s('line', { x1: CX, y1: CY + 12, x2: CX, y2: 232, class: 'valve-stem' }),
      s('rect', { x: CX - 18, y: 232, width: 36, height: 80, rx: 4, class: 'syringe-barrel' }),
      (liquid = s('rect', { x: CX - 16, y: 234, width: 32, height: 0, class: 'syringe-liquid' })),
      (plunger = s('rect', { x: CX - 18, y: 234, width: 36, height: 6, rx: 2, class: 'syringe-plunger' })),
      (fillText = s('text', { x: CX + 28, y: 276, class: 'syringe-text' })),
    );
    for (let i = 0; i < n; i++) {
      const p = i + 1;
      const { x, y } = at(i, n, R);
      const lab = at(i, n, LABEL_R);
      const role = roleOf(p);
      const g = s('g', { class: `valve-port${role ? ` role-${role}` : ''}`, tabindex: 0, role: 'button', 'aria-label': `Turn valve to port ${p}${role ? `, ${roleName[role]}` : ''}`, 'data-port': p },
        s('circle', { cx: x, cy: y, r: 15 }),
        s('text', { x, y: y + 5, class: 'port-num' }, String(p)),
      );
      if (role) {
        const anchor = Math.abs(lab.x - CX) < 8 ? 'middle' : lab.x > CX ? 'start' : 'end';
        g.append(s('text', { x: lab.x, y: lab.y + 4, class: 'port-role', 'text-anchor': anchor }, roleName[role]));
      }
      g.addEventListener('click', () => void turnTo(p));
      g.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void turnTo(p)));
      svg.append(g);
      portEls.push(g);
    }
  }

  function update() {
    const v = dev.snapshot.values;
    const sw = dev.snapshot.switches;
    const n = Math.max(2, Math.round(v.portCount ?? 6));
    const r = roles();
    const key = `${n}|${r.flask}|${r.reagent}|${r.waste}`;
    if (key !== drawnFor) {
      build(n);
      drawnFor = key;
    }
    const port = v.port;
    const moving = v.busy === 1;
    const flow = v.flow ?? 0;
    for (const g of portEls) {
      const p = Number(g.dataset.port);
      g.classList.toggle('is-open', p === port);
      g.classList.toggle('on-route', !!(sw.dose || sw.purge) && (p === r.reagent || p === (sw.dose ? r.flask : r.waste)));
    }
    // Open path from the syringe (hub) to the port the valve is on.
    if (port !== undefined && port >= 1 && port <= n) {
      const e = at(port - 1, n, R - 15);
      open.setAttribute('x2', String(e.x));
      open.setAttribute('y2', String(e.y));
      open.classList.remove('unknown');
      // Arrow half way along: pointing out while pushing, in while drawing.
      if (moving && Math.abs(flow) > 1e-6) {
        const mx = (CX + e.x) / 2;
        const my = (CY + e.y) / 2;
        const ang = Math.atan2(e.y - CY, e.x - CX) + (flow > 0 ? 0 : Math.PI);
        const pt = (d: number, da: number) => `${mx + d * Math.cos(ang + da)},${my + d * Math.sin(ang + da)}`;
        arrow.setAttribute('d', `M${pt(9, 0)} L${pt(9, 2.5)} L${pt(9, -2.5)} Z`);
      } else arrow.setAttribute('d', '');
    } else {
      open.setAttribute('x2', String(CX));
      open.setAttribute('y2', String(CY));
      open.classList.add('unknown');
      arrow.setAttribute('d', '');
    }
    // Route of a running job: reagent → hub → flask (dose) or waste (purge).
    const to = sw.dose ? r.flask : sw.purge ? r.waste : undefined;
    if (to !== undefined && r.reagent >= 1 && r.reagent <= n && to >= 1 && to <= n) {
      const a = at(r.reagent - 1, n, R);
      const b = at(to - 1, n, R);
      route.setAttribute('d', `M${a.x},${a.y} L${CX},${CY} L${b.x},${b.y}`);
    } else route.setAttribute('d', '');
    // Syringe: liquid from the top of the barrel down to the plunger.
    const cap = v.capacity ?? 0;
    const vol = v.volume;
    const frac = cap > 0 && vol !== undefined ? Math.min(1, Math.max(0, vol / cap)) : 0;
    const hgt = 70 * frac;
    liquid.setAttribute('height', String(hgt));
    plunger.setAttribute('y', String(234 + hgt));
    fillText.textContent = vol === undefined ? '— mL' : `${vol.toFixed(3)} mL`;
    // Words for what the picture shows (also for screen readers).
    const portWord = port === undefined ? 'unknown port' : `port ${port}${roleOf(port) ? ` (${roleName[roleOf(port)].toLowerCase()})` : ''}`;
    const paused = v.paused === 1;
    const doing = paused ? `${sw.dose ? 'Dose' : 'Purge'} paused: fix what you need, then Resume` : sw.dose ? 'Dosing: reagent → syringe → flask' : sw.purge ? 'Purging: reagent → syringe → waste' : moving ? (flow > 1e-6 ? 'Pushing out' : flow < -1e-6 ? 'Drawing in' : 'Moving') : 'Idle';
    caption.textContent = `${doing} · valve on ${portWord} · tap a port to turn the valve`;
    svg.setAttribute('aria-label', caption.textContent);
  }

  update();
  return { el, update };
}
