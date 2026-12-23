/**
 * An account's notification settings (spec chapter 9): which of its apps may notify it, and how (banner,
 * sound), and do not disturb. One record every app and device reads; the Notifications app
 * (notify.peer.ooo) writes it.
 *
 *   import { createNotifySettings, decideNotification, showNotification } from 'pigeonidp/notify';
 *   const settings = createNotifySettings({ open: (room, o) => node.openStorage(room, o), pub: account.pub, keys });
 *   await settings.addApp({ id: 'jot', name: 'Jot', icon: 'https://jot.ooo/icon-192.png' });
 *   await showNotification({ settings: await settings.get(), app: 'jot', title: 'New card', body: '…' });
 *
 * The record holds switches and times only, never what a notification says (§9).
 */

export const NOTIFY_ROOM = 'pigeonidp/notify';
export const SETTINGS_KEY = 'settings';
const MAX_BYTES = 16 * 1024;
const APP_ID = /^[a-z0-9._-]{1,64}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const isBool = (x) => typeof x === 'boolean';
const isTime = (x) => typeof x === 'number' && Number.isFinite(x);
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

function validZone(zone) {
  if (typeof zone !== 'string' || !zone) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

function validIcon(icon) {
  if (typeof icon !== 'string' || icon.length > 512) return false;
  try { return new URL(icon).protocol === 'https:'; } catch { return false; }
}

/** §9.2: whether a value is a valid settings record. */
export function validSettings(s) {
  if (!isObject(s) || s.v !== 1 || !isTime(s.updated) || !isObject(s.apps) || !isObject(s.dnd)) return false;
  try { if (new TextEncoder().encode(JSON.stringify(s)).length > MAX_BYTES) return false; } catch { return false; }
  for (const [id, a] of Object.entries(s.apps)) {
    if (!APP_ID.test(id) || !isObject(a) || !isBool(a.on) || !isBool(a.banner) || !isBool(a.sound)) return false;
    if (a.name !== undefined && (typeof a.name !== 'string' || a.name.length > 64)) return false;
    if (a.icon !== undefined && !validIcon(a.icon)) return false;
  }
  const { until, schedule, zone } = s.dnd;
  if (!(until === null || isTime(until))) return false;
  if (!validZone(zone)) return false;
  if (schedule !== null) {
    if (!isObject(schedule) || !HHMM.test(schedule.from) || !HHMM.test(schedule.to)) return false;
    if (schedule.days !== undefined && !(Array.isArray(schedule.days)
      && schedule.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return false;
  }
  return true;
}

/** §9.3: settings with nothing set. */
export function emptySettings(zone = localZone()) {
  return { v: 1, apps: {}, dnd: { until: null, schedule: null, zone }, updated: 0 };
}

export function localZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** §9.3: one app's switches (the defaults when it isn't listed). */
export function appSettings(settings, appId) {
  const a = validSettings(settings) ? settings.apps[appId] : null;
  return a ? { on: a.on, banner: a.banner, sound: a.sound } : { on: true, banner: true, sound: true };
}

/** Weekday (0 Sunday) and minutes since midnight of `now` in `zone`. */
function localTime(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** §9.4: whether a do-not-disturb schedule covers `now`. */
export function scheduleCovers(schedule, zone, now) {
  if (!schedule) return false;
  const from = toMinutes(schedule.from), to = toMinutes(schedule.to);
  if (from === to) return false;
  const { day, minutes } = localTime(now, zone);
  const startsOn = (d) => !schedule.days || schedule.days.includes(d);
  if (from < to) return minutes >= from && minutes < to && startsOn(day);
  // Past midnight: before midnight the stretch started today, after it yesterday.
  if (minutes >= from) return startsOn(day);
  if (minutes < to) return startsOn((day + 6) % 7);
  return false;
}

/** §9.4: whether, and how, a notification from `appId` shows now. */
export function decideNotification(settings, appId, now = Date.now()) {
  const none = { show: false, banner: false, sound: false };
  const s = validSettings(settings) ? settings : null;
  const app = appSettings(s, appId);
  if (!app.on) return none;
  if (s?.dnd.until && s.dnd.until > now) return none;
  if (s && scheduleCovers(s.dnd.schedule, s.dnd.zone, now)) return none;
  if (!app.banner && !app.sound) return none;
  return { show: true, banner: app.banner, sound: app.sound };
}

/** §9.5: the settings with this app added at the defaults, or the same settings when it is listed. */
export function withApp(settings, { id, name, icon } = {}, now = Date.now()) {
  if (!APP_ID.test(id || '')) throw new Error('an app id is 1 to 64 of a-z 0-9 . _ -');
  const base = validSettings(settings) ? settings : emptySettings();
  if (base.apps[id]) return base;
  const entry = { on: true, banner: true, sound: true };
  if (typeof name === 'string' && name) entry.name = name.slice(0, 64);
  if (icon && validIcon(icon)) entry.icon = icon;
  return { ...base, apps: { ...base.apps, [id]: entry }, updated: Math.max(now, base.updated + 1) };
}

/** §9.2: of two records, the valid one written later (or null). */
export function newerSettings(a, b) {
  const va = validSettings(a), vb = validSettings(b);
  if (va && vb) return b.updated > a.updated ? b : a;
  return va ? a : vb ? b : null;
}

/**
 * The account's settings on the storage servers (§9.1): read, watched (§9.6) and, with the account's
 * keys, written. `open(room, { owner, signingKeys })` opens a PeerPigeon storage room
 * (PeerPigeonNode.openStorage does); `pub` is the account's public key.
 */
export function createNotifySettings({ open, pub, keys = null, timeoutMs = 5000 } = {}) {
  if (typeof open !== 'function') throw new Error('createNotifySettings needs open(room, options)');
  if (typeof pub !== 'string' || !pub) throw new Error('createNotifySettings needs the account pub');
  if (keys && keys.pub !== pub) throw new Error("the keys are not this account's");
  const signingKeys = keys?.priv ? { pub: keys.pub, priv: keys.priv } : null;
  let current = null;
  let roomP = null;
  const listeners = new Set();
  let unsubscribe = [];

  const set = (value) => {
    const next = newerSettings(current, value);
    if (next && next !== current) {
      current = next;
      for (const fn of listeners) { try { fn(current); } catch { /* a listener's own fault */ } }
    }
    return current;
  };

  const room = () => (roomP ??= Promise.resolve(open(NOTIFY_ROOM, { owner: pub, signingKeys })).then((r) => {
    // §9.6: a change from another device arrives by itself.
    if (typeof r?.subscribeKey === 'function') unsubscribe.push(r.subscribeKey('public', SETTINGS_KEY));
    if (typeof r?.subscribe === 'function') {
      unsubscribe.push(r.subscribe((event) => {
        if (event?.key === SETTINGS_KEY && (event.space ?? 'public') === 'public') set(event.value ?? event.record?.value);
      }));
    }
    return r;
  }).catch((error) => { roomP = null; throw error; }));

  /** The settings (the defaults of §9.3 when none are kept). */
  async function get() {
    const r = await room();
    const found = await r.retrieve('public', SETTINGS_KEY, { timeoutMs }).catch(() => null);
    set(found?.value ?? null);
    return current ?? emptySettings();
  }

  /** Writes settings (needs the account's keys); keeps them only if they are the newer. */
  async function save(next) {
    if (!signingKeys) throw new Error('saving settings needs the account keys');
    if (!validSettings(next)) throw new Error('not valid notification settings');
    const r = await room();
    await r.put('public', SETTINGS_KEY, next, { waitForServers: true });
    return set(next);
  }

  /** §9.5: adds this app at the defaults if the account hasn't got it listed. */
  async function addApp(app) {
    const now = await get();
    const next = withApp(validSettings(now) && now.updated ? now : null, app);
    if (next === now || !signingKeys) return now;
    return save(next);
  }

  function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  async function close() {
    for (const off of unsubscribe) { try { off(); } catch { /* gone */ } }
    unsubscribe = [];
    const r = await roomP?.catch(() => null);
    roomP = null;
    await r?.close?.().catch?.(() => {});
  }

  return { get, save, addApp, onChange, close, get current() { return current; } };
}

/**
 * Shows a notification in a browser as the settings say (§9.4): nothing, a banner with or without its
 * sound, or the sound alone. `registration`: the page's service worker registration (a click then reaches
 * the service worker's notificationclick); without one, the Notification constructor and `onClick`.
 * Returns what was decided.
 */
export async function showNotification({ settings, app, title, body = '', tag, data, icon, registration, onClick, now = Date.now() } = {}) {
  const d = decideNotification(settings, app, now);
  if (!d.show) return d;
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  if (d.banner && g.Notification?.permission === 'granted') {
    const options = { body: String(body).slice(0, 240), tag, data, icon, silent: !d.sound };
    if (registration?.showNotification) await registration.showNotification(String(title).slice(0, 80), options);
    else {
      const n = new g.Notification(String(title).slice(0, 80), options);
      if (onClick) n.onclick = () => { onClick(); n.close(); };
    }
  } else if (d.sound && !d.banner) {
    chime();
  }
  return d;
}

/** A short two-note sound, for a notification that sounds without a banner. */
function chime() {
  try {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const t = ctx.currentTime;
    for (const [i, f] of [[0, 880], [1, 1320]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.15, t + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start(t + i * 0.12); o.stop(t + i * 0.12 + 0.3);
    }
    setTimeout(() => ctx.close?.(), 800);
  } catch { /* no sound */ }
}
