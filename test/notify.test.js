// Notification settings, spec chapter 9. Storage is a stand-in room (owned, put/retrieve/subscribe), so no
// relay or storage server is reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTIFY_ROOM, SETTINGS_KEY, validSettings, emptySettings, appSettings, decideNotification, scheduleCovers,
  withApp, newerSettings, createNotifySettings, showNotification,
} from '../notify.js';

const base = () => ({
  v: 1,
  apps: { jot: { on: true, banner: true, sound: true, name: 'Jot', icon: 'https://jot.ooo/icon-192.png' } },
  dnd: { until: null, schedule: null, zone: 'America/Chicago' },
  updated: 1000,
});
// Wed Dec 23 2026, 13:30 in Chicago (19:30 UTC).
const WED_1330_CHICAGO = Date.UTC(2026, 11, 23, 19, 30);

function fakeRooms() {
  const rooms = new Map();
  const opened = [];
  const open = (name, options) => {
    opened.push({ name, options });
    const id = `${name}|${options?.owner}`;
    let r = rooms.get(id);
    if (!r) {
      const data = new Map();
      const listeners = new Set();
      const watched = new Set();
      r = {
        data, listeners, watched,
        async retrieve(space, key) { return data.has(`${space}/${key}`) ? { value: data.get(`${space}/${key}`) } : null; },
        async put(space, key, value) {
          if (!options?.signingKeys || options.signingKeys.pub !== options.owner) throw new Error('not the owner');
          data.set(`${space}/${key}`, value);
        },
        subscribeKey(space, key) { watched.add(`${space}/${key}`); return () => watched.delete(`${space}/${key}`); },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        // Another device's write arriving.
        remote(space, key, value) { data.set(`${space}/${key}`, value); for (const fn of listeners) fn({ space, key, value }); },
        async close() {},
      };
      rooms.set(id, r);
    }
    return r;
  };
  return { open, rooms, opened };
}

test('§9.1 the settings are in pigeonidp/notify, owned by the account, at public/settings', async () => {
  const { open, opened, rooms } = fakeRooms();
  const s = createNotifySettings({ open, pub: 'PUB', keys: { pub: 'PUB', priv: 'PRIV' } });
  await s.addApp({ id: 'jot', name: 'Jot' });
  assert.equal(opened[0].name, NOTIFY_ROOM);
  assert.equal(opened[0].options.owner, 'PUB');
  const room = rooms.get(`${NOTIFY_ROOM}|PUB`);
  assert.ok(room.data.get(`public/${SETTINGS_KEY}`).apps.jot);
});

test('§9.1 settings are written only with the account keys', async () => {
  const { open } = fakeRooms();
  const s = createNotifySettings({ open, pub: 'PUB' });
  await assert.rejects(s.save(base()), /account keys/);
  assert.throws(() => createNotifySettings({ open, pub: 'PUB', keys: { pub: 'OTHER', priv: 'x' } }), /not this account/);
});

test('§9.2 a valid record passes', () => {
  assert.equal(validSettings(base()), true);
  assert.equal(validSettings(emptySettings('UTC')), true);
});

test('§9.2 a record that breaks any rule is treated as absent', () => {
  const broken = [
    (s) => { s.v = 2; },
    (s) => { delete s.updated; },
    (s) => { s.apps = []; },
    (s) => { s.apps['Bad Id'] = { on: true, banner: true, sound: true }; },
    (s) => { s.apps.jot.on = 'yes'; },
    (s) => { s.apps.jot.banner = 1; },
    (s) => { delete s.apps.jot.sound; },
    (s) => { s.apps.jot.name = 'x'.repeat(65); },
    (s) => { s.apps.jot.icon = 'http://jot.ooo/icon.png'; },
    (s) => { s.apps.jot.icon = `https://jot.ooo/${'x'.repeat(512)}`; },
    (s) => { s.dnd.until = 'soon'; },
    (s) => { s.dnd.zone = 'Not/AZone'; },
    (s) => { s.dnd.schedule = { from: '22:00', to: '7:00' }; },
    (s) => { s.dnd.schedule = { from: '24:00', to: '07:00' }; },
    (s) => { s.dnd.schedule = { from: '22:00', to: '07:00', days: [7] }; },
    (s) => { s.apps.big = { on: true, banner: true, sound: true, name: 'x' }; for (let i = 0; i < 400; i++) s.apps[`app${i}`] = { on: true, banner: true, sound: true, name: 'x'.repeat(60) }; },
  ];
  for (const change of broken) {
    const s = base();
    s.apps.jot.on = false; // turned off by this record...
    change(s);
    assert.equal(validSettings(s), false, String(change));
    // ...which, broken, counts as absent: the defaults, so the app shows.
    assert.deepEqual(decideNotification(s, 'jot', WED_1330_CHICAGO), { show: true, banner: true, sound: true }, String(change));
  }
});

test('§9.2 of two valid records the later one is kept', () => {
  const a = base(), b = { ...base(), updated: 2000 };
  assert.equal(newerSettings(a, b), b);
  assert.equal(newerSettings(b, a), b);
  assert.equal(newerSettings(a, { v: 9 }), a);
  assert.equal(newerSettings(null, null), null);
});

test('§9.3 no record, or an app not listed, means on with banner and sound; no do not disturb', () => {
  assert.deepEqual(appSettings(null, 'chess'), { on: true, banner: true, sound: true });
  assert.deepEqual(appSettings(base(), 'chess'), { on: true, banner: true, sound: true });
  assert.deepEqual(decideNotification(null, 'chess', WED_1330_CHICAGO), { show: true, banner: true, sound: true });
});

test('§9.4 an app turned off shows nothing', () => {
  const s = base(); s.apps.jot.on = false;
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO).show, false);
  assert.equal(decideNotification(s, 'chess', WED_1330_CHICAGO).show, true, 'other apps unaffected');
});

test('§9.4 do not disturb until a later time shows nothing, and ends then', () => {
  const s = base(); s.dnd.until = WED_1330_CHICAGO + 60_000;
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO).show, false);
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO + 60_000).show, true);
});

test('§9.4 a schedule in the day covers from its start up to (not including) its end, in its own zone', () => {
  const s = base(); s.dnd.schedule = { from: '13:00', to: '14:00' };
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO).show, false);
  assert.equal(decideNotification(s, 'jot', Date.UTC(2026, 11, 23, 20, 0)).show, true, '14:00 Chicago is not covered');
  assert.equal(decideNotification(s, 'jot', Date.UTC(2026, 11, 23, 19, 0)).show, false, '13:00 Chicago is covered');
  s.dnd.zone = 'UTC'; // 19:30 UTC: outside 13:00 to 14:00 there
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO).show, true);
});

test('§9.4 a schedule whose end is earlier than its start runs past midnight', () => {
  const sched = { from: '22:00', to: '07:00' };
  const chicago = (h, m, day = 23) => Date.UTC(2026, 11, day, h + 6, m); // CST is UTC-6
  assert.equal(scheduleCovers(sched, 'America/Chicago', chicago(23, 0)), true);
  assert.equal(scheduleCovers(sched, 'America/Chicago', chicago(3, 0)), true);
  assert.equal(scheduleCovers(sched, 'America/Chicago', chicago(7, 0)), false);
  assert.equal(scheduleCovers(sched, 'America/Chicago', chicago(12, 0)), false);
});

test('§9.4 with days, only a stretch that starts on one of them counts', () => {
  const sched = { from: '22:00', to: '07:00', days: [5] }; // Friday nights
  // Fri Dec 25 2026 23:00 and Sat Dec 26 03:00 Chicago: Friday's night.
  assert.equal(scheduleCovers(sched, 'America/Chicago', Date.UTC(2026, 11, 26, 5, 0)), true);
  assert.equal(scheduleCovers(sched, 'America/Chicago', Date.UTC(2026, 11, 26, 9, 0)), true);
  // Sat Dec 26 23:00: Saturday's night, not listed.
  assert.equal(scheduleCovers(sched, 'America/Chicago', Date.UTC(2026, 11, 27, 5, 0)), false);
  // Thu Dec 24 03:00 is Wednesday's night, not listed.
  assert.equal(scheduleCovers(sched, 'America/Chicago', Date.UTC(2026, 11, 24, 9, 0)), false);
});

test('§9.4 a schedule whose start equals its end covers nothing', () => {
  assert.equal(scheduleCovers({ from: '09:00', to: '09:00' }, 'UTC', Date.UTC(2026, 11, 23, 9, 0)), false);
});

test('§9.4 banner and sound follow the app; both off shows nothing', () => {
  const s = base();
  s.apps.jot.sound = false;
  assert.deepEqual(decideNotification(s, 'jot', WED_1330_CHICAGO), { show: true, banner: true, sound: false });
  s.apps.jot.sound = true; s.apps.jot.banner = false;
  assert.deepEqual(decideNotification(s, 'jot', WED_1330_CHICAGO), { show: true, banner: false, sound: true });
  s.apps.jot.sound = false;
  assert.equal(decideNotification(s, 'jot', WED_1330_CHICAGO).show, false);
});

test('§9.5 an app adds itself at the defaults and never changes an entry that is there', async () => {
  const added = withApp(base(), { id: 'chess', name: 'PigeonChess', icon: 'https://chess.peer.ooo/icon.png' }, 5000);
  assert.deepEqual(added.apps.chess, { on: true, banner: true, sound: true, name: 'PigeonChess', icon: 'https://chess.peer.ooo/icon.png' });
  assert.ok(added.updated > base().updated);
  const off = base(); off.apps.jot.on = false;
  assert.equal(withApp(off, { id: 'jot', name: 'Jot' }), off, 'listed: the same settings');

  const { open, rooms } = fakeRooms();
  const s = createNotifySettings({ open, pub: 'PUB', keys: { pub: 'PUB', priv: 'PRIV' } });
  await s.save(off);
  await s.addApp({ id: 'jot', name: 'Jot' });
  assert.equal(rooms.get(`${NOTIFY_ROOM}|PUB`).data.get('public/settings').apps.jot.on, false);
});

test('§9.6 a change from another device is used as it arrives, without asking', async () => {
  const { open, rooms } = fakeRooms();
  const s = createNotifySettings({ open, pub: 'PUB', keys: { pub: 'PUB', priv: 'PRIV' } });
  await s.get();
  const room = rooms.get(`${NOTIFY_ROOM}|PUB`);
  assert.ok(room.watched.has('public/settings'), 'the settings key is watched');
  const seen = [];
  s.onChange((x) => seen.push(x));
  const off = base(); off.apps.jot.on = false; off.updated = 9000;
  room.remote('public', 'settings', off);
  assert.equal(s.current, off);
  assert.equal(seen.length, 1);
  assert.equal(decideNotification(s.current, 'jot', WED_1330_CHICAGO).show, false);
  // An older record arriving later doesn't win (§9.2).
  room.remote('public', 'settings', { ...base(), updated: 10 });
  assert.equal(s.current, off);
});

test('showNotification follows the decision: nothing, a silent banner, or a banner with sound', async () => {
  const shown = [];
  globalThis.Notification = class { constructor(title, o) { shown.push({ title, ...o }); } static permission = 'granted'; };
  try {
    const s = base();
    s.apps.jot.on = false;
    assert.equal((await showNotification({ settings: s, app: 'jot', title: 't', now: WED_1330_CHICAGO })).show, false);
    assert.equal(shown.length, 0);
    s.apps.jot.on = true; s.apps.jot.sound = false;
    await showNotification({ settings: s, app: 'jot', title: 'New card', body: 'b', now: WED_1330_CHICAGO });
    assert.equal(shown.at(-1).silent, true);
    s.apps.jot.sound = true;
    const reg = { calls: [], async showNotification(title, o) { this.calls.push({ title, ...o }); } };
    await showNotification({ settings: s, app: 'jot', title: 'New card', registration: reg, now: WED_1330_CHICAGO });
    assert.equal(reg.calls.length, 1);
    assert.equal(reg.calls[0].silent, false);
  } finally {
    delete globalThis.Notification;
  }
});
