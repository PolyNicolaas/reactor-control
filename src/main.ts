import './styles.css';
import { App, type Run } from './core/app';
import type { DeviceInstance } from './core/device';
import { serialSupported } from './core/serialTransport';
import { openAddDevice, reconnectDevice, reconnectSaved } from './ui/addDevice';
import { liveChart } from './ui/chart';
import { changesCsv, eventsCsv, runFileStem, samplesCsv } from './ui/csv';
import { h, toast } from './ui/dom';
import { devicePanel, hotText } from './ui/panel';
import { getDriver } from './modules';
import type { CameraModule } from './camera/camera';
import { cameraPanel, openAddCamera } from './ui/cameraPanel';
import { mediaCsv, mediaZip } from './ui/mediaExport';
import { programPanel } from './ui/programPanel';

const app = new App();

// ---------- layout ----------
const chips = h('div', { class: 'chips' });
const stopBtn = h('button', { class: 'stop-all', onclick: () => stopAll() }, 'STOP ALL');
// Recording is always on (D73): one button for a fresh recording, and downloads at any time.
const recDot = h('span', { class: 'rec-dot', 'aria-hidden': 'true' });
const recState = h('span', { class: 'rec-state' }, 'Not recording: add a device');
const dlBtn = h('button', { onclick: () => app.run && downloadRun(app.run, dlBtn), disabled: true }, 'Download recording') as HTMLButtonElement;
const prevBtn = h('button', { onclick: () => app.previous && downloadRun(app.previous, prevBtn), hidden: true }, 'Download previous') as HTMLButtonElement;
const recBtn = h('button', { class: 'rec', onclick: () => newRecording() }, 'New recording');
const noteInput = h('input', { type: 'text', placeholder: 'Add a note, e.g. "added reagent B"', 'aria-label': 'Note' }) as HTMLInputElement;
const panels = h('div', { class: 'panels' });
const chartHost = h('div', { class: 'chart' });
const devHint = h('span', { class: 'hint' }, 'Drag ⠿ to reorder; the chart lanes follow.');
const welcome = h(
  'div',
  { class: 'welcome' },
  h('p', {}, h('strong', {}, 'Start here: '), 'press ', h('strong', {}, 'Add device'), ' and choose the unit (hotplate, stirrer, pump). Plug it into this computer first.'),
  h('p', { class: 'hint' }, 'No unit at hand? Tick “Simulated device” to try everything safely. Recording starts by itself once a unit is added.'),
);
const program = programPanel(app);
const logList = h('ol', { class: 'log' });

document.getElementById('app')!.replaceChildren(
  h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'brand' }, h('strong', {}, 'Reactor Control'), h('span', { class: 'sub' }, 'Control and record the units on this bench')),
    chips,
    stopBtn,
  ),
  serialSupported() ? '' :
    h('div', { class: 'banner' }, 'This browser has no Web Serial, so real units cannot connect here. Open this page in Chrome or Edge on a computer, or Chromium on the Raspberry Pi. Simulated devices still work.'),
  h(
    'main',
    {},
    // Controls first: one card per unit, each grouped by function. The chart follows and can be folded.
    h('section', { class: 'devices' }, h('div', { class: 'section-head' }, h('h2', {}, 'Devices'), devHint), welcome, panels),
    program.el,
    h(
      'details',
      { class: 'card chart-card', open: true, id: 'chart-card' },
      h('summary', {}, h('h2', {}, 'Live chart'), h('span', { class: 'hint' }, 'One lane per unit. Tap a name to show or hide its line.')),
      chartHost,
    ),
  ),
  h(
    'footer',
    { class: 'runbar' },
    recDot,
    recState,
    dlBtn,
    prevBtn,
    recBtn,
    h('form', { class: 'note-form', onsubmit: (e: Event) => { e.preventDefault(); addNote(); } }, noteInput, h('button', { type: 'submit' }, 'Add note')),
  ),
  h('details', { class: 'card log-card' }, h('summary', {}, 'Event log'), logList),
);

const chart = liveChart(app, chartHost);
const chartCard = document.getElementById('chart-card') as HTMLElement;

// ---------- panels ----------
const views = new Map<DeviceInstance, ReturnType<typeof devicePanel>>();
const camViews = new Map<CameraModule, ReturnType<typeof cameraPanel>>();
let lastIds = '';

function renderPanels() {
  const ids = app.devices.map((d) => `${d.id}:${d.label}:${JSON.stringify(d.groupLabels)}`).join('|') + '#' + app.missing.map((m) => m.id).join('|') + '#' + app.cameras.map((c) => c.id).join('|');
  if (ids !== lastIds) {
    lastIds = ids;
    for (const dev of [...views.keys()]) if (!app.devices.includes(dev)) views.delete(dev);
    const els: Node[] = [];
    for (const dev of app.devices) {
      if (!views.has(dev)) {
        const v = devicePanel(app, dev, (d) => reconnectDevice(app, d));
        enableReorder(v.handle, v.el, dev);
        views.set(dev, v);
      }
      els.push(views.get(dev)!.el);
    }
    for (const m of app.missing) {
      els.push(
        h(
          'section',
          { class: 'panel is-missing', style: `--dev:${m.color}` },
          h('header', {}, h('span', { class: 'dot' }), h('div', { class: 'dev-title' }, h('span', { class: 'dev-label' }, m.label), h('span', { class: 'dev-model' }, getDriver(m.model).displayName))),
          (() => {
            // A hotplate that was hot when last seen may still be hot.
            const hot = getDriver(m.model).hot;
            const lh = m.lastHot;
            const show = hot && lh && lh.v >= hot.above && Date.now() - lh.t < 60 * 60_000;
            return show ? h('p', { class: 'hot-badge', 'data-state': 'maybe' }, hotText({ state: 'maybe', ...lh })) : false;
          })(),
          h('p', {}, 'Saved on this page, but its USB port is not connected or not yet allowed in this browser.'),
          h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => reconnectSaved(app, m) }, 'Reconnect'), h('button', { onclick: () => app.forgetMissing(m.id) }, 'Forget')),
        ),
      );
    }
    for (const cam of [...camViews.keys()]) if (!app.cameras.includes(cam)) camViews.delete(cam);
    for (const cam of app.cameras) {
      if (!camViews.has(cam)) camViews.set(cam, cameraPanel(app, cam));
      els.push(camViews.get(cam)!.el);
    }
    els.push(
      h(
        'div',
        { class: 'add-row' },
        h('button', { class: 'add-tile', onclick: () => openAddDevice(app) }, h('span', { class: 'plus' }, '+'), 'Add device'),
        h('button', { class: 'add-tile', onclick: () => openAddCamera(app) }, h('span', { class: 'plus' }, '+'), 'Add camera'),
      ),
    );
    panels.replaceChildren(...els);
    // An empty page says where to start; the chart and the program appear once there is a unit.
    const none = !app.devices.length && !app.missing.length;
    welcome.hidden = !none;
    devHint.hidden = app.devices.length < 2;
    chartCard.hidden = !app.devices.length;
    chart.rebuild();
  }
  for (const v of views.values()) v.update();
  for (const v of camViews.values()) v.update();
  chips.replaceChildren(
    ...app.devices.map((d) => h('span', { class: 'chip', style: `--dev:${d.color}`, 'data-state': d.status.toLowerCase().replace(/\s+/g, '-') }, h('span', { class: 'dot' }), `${d.label}: ${d.status}`)),
    ...app.cameras.map((c) => h('span', { class: 'chip', 'data-state': c.status === 'Not available' ? 'disconnected' : 'idle' }, h('span', { class: 'dot' }), `${c.label}: ${c.status}`)),
  );
  showRecording();
}

function showRecording() {
  const run = app.run;
  recDot.classList.toggle('on', !!run);
  dlBtn.disabled = !run;
  recBtn.disabled = !run;
  prevBtn.hidden = !app.previous;
  if (app.previous) prevBtn.textContent = app.previous.downloaded ? 'Download previous' : 'Download previous (not downloaded yet)';
  if (!run) {
    recState.textContent = 'Not recording: add a device';
    return;
  }
  const s = Math.round((Date.now() - run.startedAt) / 1000);
  const hms = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const saved = app.saved.error ? ` · NOT SAVED in this browser (${app.saved.error})` : app.saved.at ? ' · saved' : '';
  recState.textContent = `Recording ${hms} · ${run.changes.length} change${run.changes.length === 1 ? "" : "s"}${saved}`;
  recState.classList.toggle('bad', !!app.saved.error);
}

/** Drag a card by its handle (mouse, touch or pen); arrow keys on the handle also move it. */
function enableReorder(handle: HTMLElement, card: HTMLElement, dev: DeviceInstance) {
  let targetIndex = -1;
  const cards = () => [...panels.querySelectorAll<HTMLElement>('.panel[data-id]')];
  const clearMarks = () => cards().forEach((c) => c.classList.remove('drop-before', 'drop-after'));

  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    card.classList.add('dragging');
    targetIndex = app.devices.indexOf(dev);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!card.classList.contains('dragging')) return;
    const others = cards().filter((c) => c !== card);
    clearMarks();
    let idx = others.findIndex((c) => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (idx === -1) {
      idx = others.length;
      others.at(-1)?.classList.add('drop-after');
    } else {
      others[idx].classList.add('drop-before');
    }
    targetIndex = idx;
  });
  const end = () => {
    if (!card.classList.contains('dragging')) return;
    card.classList.remove('dragging');
    clearMarks();
    if (targetIndex >= 0) app.moveDevice(dev, targetIndex);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('keydown', (e) => {
    const i = app.devices.indexOf(dev);
    if (e.key === 'ArrowUp') app.moveDevice(dev, i - 1);
    else if (e.key === 'ArrowDown') app.moveDevice(dev, i + 1);
    else return;
    e.preventDefault();
    requestAnimationFrame(() => views.get(dev)?.handle.focus());
  });
}

let raf = 0;
app.changed.on(() => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(renderPanels);
});

app.sampled.on(() => showRecording());

app.logged.on((e) => {
  const dev = app.devices.find((d) => d.id === e.deviceId) ?? app.cameras.find((c) => c.id === e.deviceId);
  logList.prepend(h('li', { class: e.kind }, h('time', {}, new Date(e.t).toLocaleTimeString()), dev ? ` ${dev.label}: ` : ' ', e.text));
  while (logList.children.length > 300) logList.lastChild!.remove();
});

// Save the page (last hot-plate reading included) when the tab is closed or reloaded.
window.addEventListener('pagehide', () => app.save());

// ---------- actions ----------
async function stopAll() {
  const { failed, offline } = await app.stopAll();
  if (failed.length) toast(`STOP FAILED on ${failed.join('; ')}. Stop it on the unit itself.`, 'error');
  else toast(`Stop all sent to every connected unit${offline.length ? ` (not connected, not stopped: ${offline.join(', ')})` : ''}`, offline.length ? 'error' : undefined);
}

async function newRecording() {
  if (!confirm('End this recording and start a new one? This one stays downloadable as the previous recording until the next new recording.')) return;
  recBtn.setAttribute('disabled', '');
  if (app.cameras.length) recState.textContent = 'Saving the last camera clip…';
  await app.newRun();
  recBtn.removeAttribute('disabled');
  toast('New recording started. The previous one can still be downloaded.');
}

/** One zip: samples, changes, events, media index and the camera files (D73). The current recording can be downloaded at any time. */
async function downloadRun(run: Run, btn: HTMLButtonElement) {
  const stem = runFileStem(run);
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing zip…';
  try {
    await app.flush();
    const blob = await mediaZip(stem, [
      ['samples.csv', samplesCsv(run)],
      ['changes.csv', changesCsv(run)],
      ['events.csv', eventsCsv(run)],
      ['media.csv', mediaCsv(run)],
    ], run.media);
    downloadBlob(`${stem}.zip`, blob);
    app.markDownloaded(run);
  } catch (e) {
    toast(`Could not build the zip: ${(e as Error).message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
    showRecording();
  }
}

function downloadBlob(name: string, blob: Blob) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 2000);
}

app.autoStarted.on((text) => {
  toast(`Recording started automatically: ${text}`);
});

// Snapshots taken while not recording download straight away.
app.looseMedia.on(({ cam, m }) => {
  const d = new Date(m.t);
  const p = (n: number) => String(n).padStart(2, '0');
  downloadBlob(`${cam.id}_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${m.ext}`, m.blob);
});

function addNote() {
  const t = noteInput.value.trim();
  if (!t) return;
  app.note(t);
  noteInput.value = '';
  toast(app.run ? 'Note added to the recording' : 'Note added to the log (not recording: add a device)');
}

// Write the recording out when the tab is hidden or closed (D73); a reload carries on with it.
document.addEventListener('visibilitychange', () => document.hidden && void app.flush());

window.addEventListener('beforeunload', (e) => {
  void app.flush();
  if (app.anyRunning) {
    e.preventDefault();
    e.returnValue = '';
  }
});

if (serialSupported()) {
  navigator.serial.addEventListener('connect', () => toast('A USB serial device was plugged in. Use Reconnect or Add device.'));
}

// ---------- start ----------
renderPanels();
// Carry on with the recording that was open before the reload, then bring the units back (D73).
void app.resumeRecording().then((resumed) => {
  if (resumed) toast('Recording continues from before the reload.');
  return app.restore();
}).then((missing) => {
  if (missing.length) toast(`${missing.length} saved device(s) need Reconnect`);
});
