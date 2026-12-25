import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRandomPair } from 'unsea';

import { createAccountRecord, updateAccountRecord, upgradeAccountRecord } from '../records.js';
import { ACCOUNTS_ROOM, accountRoom, createAccountStore, nameKey } from '../accounts.js';

const NS = 'pigeon-chess';

/** Storage servers as the store sees them: write-once records stay as first written, owned rooms take only their owner. */
function fakeServers() {
  const rooms = new Map();
  const roomOf = (name, owner) => {
    const id = owner ? `owned:${owner}:${name}` : name;
    if (!rooms.has(id)) rooms.set(id, new Map());
    return rooms.get(id);
  };
  const open = async (name, { owner, signingKeys } = {}) => {
    const data = roomOf(name, owner);
    return {
      async retrieve(space, key) { const value = data.get(`${space}:${key}`); return value === undefined ? null : { value: structuredClone(value) }; },
      async put(space, key, value) {
        if (owner && signingKeys?.pub !== owner) throw new Error('Only its owner writes to this room');
        if (space === 'frozen' && data.has(`${space}:${key}`)) throw new Error('frozen');
        data.set(`${space}:${key}`, structuredClone(value));
      },
      async close() {},
    };
  };
  return { open, rooms, roomOf };
}

test('a name is claimed by its first account and found from anywhere', async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: servers.open });
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'Alice', namespace: NS, keys, password: 'Correct-Horse-9' });
  assert.equal(await store.publish(record, keys), 'ok');
  const found = await createAccountStore({ open: servers.open }).find(NS, 'alice');
  assert.equal(found.pub, keys.pub);
  assert.ok(servers.roomOf(ACCOUNTS_ROOM).has(`frozen:${nameKey(NS, 'alice')}`));
});

test('another key cannot take a claimed name', async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: servers.open });
  const a = await generateRandomPair();
  const b = await generateRandomPair();
  await store.publish(await createAccountRecord({ alias: 'bob', namespace: NS, keys: a, password: 'Correct-Horse-9' }), a);
  const theirs = await createAccountRecord({ alias: 'Bob', namespace: NS, keys: b, password: 'Correct-Horse-9' });
  assert.equal(await store.publish(theirs, b), 'taken');
  assert.equal((await store.find(NS, 'bob')).pub, a.pub);
});

test("an account's newer record comes from its own room; nobody else can put one there", async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: servers.open });
  const keys = await generateRandomPair();
  const first = await createAccountRecord({ alias: 'carol', namespace: NS, keys, password: 'Correct-Horse-9' });
  await store.publish(first, keys);
  const second = await updateAccountRecord(first, { keys, password: 'Another-Horse-10' });
  assert.equal(await store.publish(second, keys), 'ok');
  assert.equal((await store.find(NS, 'carol')).seq, second.seq);
  const other = await generateRandomPair();
  await assert.rejects(store.publish(second, other));
  const room = await servers.open(accountRoom(NS), { owner: keys.pub, signingKeys: other });
  await assert.rejects(room.put('public', 'record', second));
});

test('a record moved over without keys claims its name; a version 1 account moves to post-quantum keys', async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: servers.open });
  const keys = await generateRandomPair();
  const legacy = await createAccountRecord({ alias: 'dave', namespace: NS, keys, password: 'Correct-Horse-9', legacy: true });
  assert.equal(await store.publish(legacy), 'ok');
  const { keys: upgradedKeys, record: upgraded } = await upgradeAccountRecord(legacy, 'Correct-Horse-9');
  assert.equal(await store.publish(upgraded, upgradedKeys), 'ok');
  assert.equal((await store.find(NS, 'dave')).v, 2);
});

test('a name nobody has is not found', async () => {
  const store = createAccountStore({ open: fakeServers().open });
  assert.equal(await store.find(NS, 'nobody'), null);
});

/** The same servers, seen through a room that is linked to `linked()` of them (PeerPigeon's serverCount()). */
function withLink(servers, linked) {
  return async (name, options) => Object.assign(await servers.open(name, options), { serverCount: () => linked() });
}

test('§4.5, §4.6 with no storage server linked, nothing is called kept nor missing: publish and find fail no-servers', async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: withLink(servers, () => 0), linkMs: 300 });
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'dave', namespace: NS, keys, password: 'Correct-Horse-9' });
  await assert.rejects(store.publish(record, keys), (error) => error.code === 'no-servers');
  await assert.rejects(store.find(NS, 'dave'), (error) => error.code === 'no-servers');
  assert.equal(servers.roomOf(ACCOUNTS_ROOM).size, 0);
});

test('§4.5 a room whose server links a moment later is waited for, then the account is kept and found', async () => {
  const servers = fakeServers();
  const opened = Date.now();
  const store = createAccountStore({ open: withLink(servers, () => (Date.now() - opened > 400 ? 1 : 0)), linkMs: 5000 });
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'erin', namespace: NS, keys, password: 'Correct-Horse-9' });
  assert.equal(await store.publish(record, keys), 'ok');
  assert.ok(servers.roomOf(ACCOUNTS_ROOM).has(`frozen:${nameKey(NS, 'erin')}`));
  assert.equal((await store.find(NS, 'erin')).pub, keys.pub);
});

test('§4.5 a claim a linked server does not take is not kept: publish fails no-servers', async () => {
  const servers = fakeServers();
  // A room linked to a server that takes nothing: PeerPigeon's requireServers rejects every write.
  const refusing = async (name, options) => {
    const room = await servers.open(name, options);
    return Object.assign(Object.create(room), {
      serverCount: () => 1,
      put: async (space, key, value, opts) => {
        if (opts?.requireServers) throw Object.assign(new Error('No storage server took the write'), { code: 'no-servers' });
        return room.put(space, key, value, opts);
      },
    });
  };
  const store = createAccountStore({ open: refusing, linkMs: 300 });
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'frank', namespace: NS, keys, password: 'Correct-Horse-9' });
  await assert.rejects(store.publish(record, keys), (error) => error.code === 'no-servers');
});

test('§4.6 an account already in reach is found without a linked server', async () => {
  const servers = fakeServers();
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'gina', namespace: NS, keys, password: 'Correct-Horse-9' });
  assert.equal(await createAccountStore({ open: withLink(servers, () => 1) }).publish(record, keys), 'ok');
  // Later, a page whose link to the servers is not up yet: the copy it can reach is enough to sign in.
  const store = createAccountStore({ open: withLink(servers, () => 0), linkMs: 300 });
  assert.equal((await store.find(NS, 'gina')).pub, keys.pub);
});

// ---- Passkeys in the store (spec §10.12) ----
import { addPasskey, removePasskey, openWithPasskey, newPasskeySalt, userHandle, b64url, PASSKEY_USERS_ROOM } from '../passkeys.js';

async function passkeyAccount(servers, alias = 'Dan') {
  const store = createAccountStore({ open: servers.open });
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias, namespace: NS, keys, password: 'Correct-Horse-9' });
  await store.publish(record, keys);
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const passkeys = await addPasskey(null, { account: record, keys, rp: 'peer.ooo', id, salt: newPasskeySalt(), secret, label: 'Phone', now: 10 });
  return { store, keys, record, id, secret, passkeys };
}

test('§10.12 a passkeys record is kept in the account room and found from anywhere; it opens the account', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  assert.equal(await a.store.publishPasskeys(a.passkeys, a.record, a.keys), 'ok');
  const other = createAccountStore({ open: servers.open });
  const account = await other.find(NS, 'dan');
  const found = await other.findPasskeys(account);
  assert.equal(found.seq, 1);
  assert.equal((await openWithPasskey(found, account, a.id, a.secret)).pub, a.keys.pub);
});

test('§10.12 publishing writes the handle record, and the handle finds the account', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  assert.ok([...servers.roomOf(PASSKEY_USERS_ROOM).keys()].some((k) => k.startsWith('frozen:user/')));
  const other = createAccountStore({ open: servers.open });
  assert.deepEqual(await other.findPasskeyUser(await userHandle(NS, 'Dan')), { namespace: NS, alias: 'Dan' });
  assert.equal(await other.findPasskeyUser(new Uint8Array(32)), null);
});

test('§10.12 a handle record naming someone else is not believed', async () => {
  const servers = fakeServers();
  const store = createAccountStore({ open: servers.open });
  const handle = await userHandle(NS, 'Dan');
  const hex = [...handle].map((b) => b.toString(16).padStart(2, '0')).join('');
  const room = await servers.open(PASSKEY_USERS_ROOM, {});
  await room.put('frozen', `user/${hex}`, { v: 1, namespace: NS, alias: 'Mallory' });
  assert.equal(await store.findPasskeyUser(handle), null);
});

test('§10.12 an older or equal passkeys record does not replace a newer one', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  const second = await addPasskey(a.passkeys, { account: a.record, keys: a.keys, rp: 'peer.ooo', id: b64url(crypto.getRandomValues(new Uint8Array(16))), salt: newPasskeySalt(), secret: crypto.getRandomValues(new Uint8Array(32)), label: 'Laptop', now: 20 });
  assert.equal(await a.store.publishPasskeys(second, a.record, a.keys), 'ok');
  assert.equal(await a.store.publishPasskeys(a.passkeys, a.record, a.keys), 'stale');
  assert.equal((await a.store.findPasskeys(a.record)).seq, 2);
  const third = await removePasskey(second, { account: a.record, keys: a.keys, id: a.id, now: 30 });
  assert.equal(await a.store.publishPasskeys(third, a.record, a.keys), 'ok');
  assert.deepEqual((await a.store.findPasskeys(a.record)).copies.map((c) => c.label), ['Laptop']);
});

test('§10.12 only the account writes its passkeys; a forged record in the room is ignored', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  const b = await generateRandomPair();
  await assert.rejects(a.store.publishPasskeys(a.passkeys, a.record, b), /not this account/);
  // Someone with the room's data (not the owner's key) put a record there by other means: it doesn't verify.
  servers.roomOf(accountRoom(NS), a.keys.pub).set('public:passkeys', { ...a.passkeys, rp: 'evil.example' });
  assert.equal(await a.store.findPasskeys(a.record), null);
});

test('§10.12 a store whose room never links fails no-servers instead of keeping passkeys in the page', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  const unlinkedOpen = async (name, options) => ({ ...(await servers.open(name, options)), serverCount: () => 0 });
  const store = createAccountStore({ open: unlinkedOpen, linkMs: 300 });
  await assert.rejects(store.publishPasskeys(a.passkeys, a.record, a.keys), (e) => e.code === 'no-servers');
});

// A page's room whose records are on the storage servers only: until a server links, it reads nothing.
function serverOnly(servers, linkedNow) {
  return async (name, options) => {
    const room = await servers.open(name, options);
    return Object.assign(Object.create(room), {
      serverCount: () => (linkedNow() ? 1 : 0),
      retrieve: async (space, key, opts) => (linkedNow() ? room.retrieve(space, key, opts) : null),
    });
  };
}

test("§10.8 a passkey's owner is not called unknown before the room links: it is waited for, then found", async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  // A page that just opened (PigeonOS's login screen): its room links to a server 400 ms later.
  const opened = Date.now();
  const page = createAccountStore({ open: serverOnly(servers, () => Date.now() - opened > 400), linkMs: 5000 });
  assert.deepEqual(await page.findPasskeyUser(await userHandle(NS, 'Dan')), { namespace: NS, alias: 'Dan' });
});

test('§10.8 with no storage server linked, a handle is neither found nor called unknown: no-servers', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  const page = createAccountStore({ open: serverOnly(servers, () => false), linkMs: 300 });
  await assert.rejects(page.findPasskeyUser(await userHandle(NS, 'Dan')), (error) => error.code === 'no-servers');
});

test('§10.8 waitMs keeps asking: a handle record that arrives a moment later is found', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  const page = createAccountStore({ open: withLink(servers, () => 1) });
  setTimeout(() => a.store.claimPasskeyUser(NS, 'Dan'), 300);
  assert.deepEqual(await page.findPasskeyUser(await userHandle(NS, 'Dan'), { waitMs: 3000 }), { namespace: NS, alias: 'Dan' });
});

test('§10.12 a handle record that is not kept is not taken for kept: claiming fails', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  // A linked room whose writes vanish without an error.
  const dropping = async (name, options) => Object.assign(Object.create(await servers.open(name, options)), {
    serverCount: () => 1,
    put: async () => {},
  });
  const store = createAccountStore({ open: dropping });
  await assert.rejects(store.claimPasskeyUser(NS, 'Dan'), (error) => error.code === 'not-kept');
});

test('§10.12 a passkey added on a page whose room has not linked yet does not wipe the account\'s other passkeys (rev 8)', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  assert.equal(await a.store.publishPasskeys(a.passkeys, a.record, a.keys), 'ok'); // the first device's passkey
  // The second device: its page just opened, the room links 400 ms later.
  const opened = Date.now();
  const page = createAccountStore({ open: serverOnly(servers, () => Date.now() - opened > 400), linkMs: 5000 });
  const previous = await page.findPasskeys(a.record);
  assert.equal(previous?.copies.length, 1, 'the first device\'s record, waited for, not "none"');
  const second = await addPasskey(previous, { account: a.record, keys: a.keys, rp: 'peer.ooo', id: b64url(crypto.getRandomValues(new Uint8Array(16))), salt: newPasskeySalt(), secret: crypto.getRandomValues(new Uint8Array(32)), label: 'Mac', now: 30 });
  assert.equal(await page.publishPasskeys(second, a.record, a.keys), 'ok');
  assert.equal((await a.store.findPasskeys(a.record)).copies.length, 2, 'both passkeys kept');
});

test('§10.12 a writer never replaces a newer passkeys record it could not see before the link (rev 8)', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  assert.equal(await a.store.publishPasskeys(a.passkeys, a.record, a.keys), 'ok');
  const fresh = await addPasskey(null, { account: a.record, keys: a.keys, rp: 'peer.ooo', id: b64url(crypto.getRandomValues(new Uint8Array(16))), salt: newPasskeySalt(), secret: crypto.getRandomValues(new Uint8Array(32)), label: 'Lost', now: 40 });
  const opened = Date.now();
  const page = createAccountStore({ open: serverOnly(servers, () => Date.now() - opened > 300), linkMs: 5000 });
  assert.equal(await page.publishPasskeys(fresh, a.record, a.keys), 'stale');
  assert.equal((await a.store.findPasskeys(a.record)).copies[0].label, 'Phone', 'the account\'s record stays');
});

test('§10.12 with no storage server linked, an account\'s passkeys are neither found nor called none: no-servers', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  const page = createAccountStore({ open: serverOnly(servers, () => false), linkMs: 300 });
  await assert.rejects(page.findPasskeys(a.record), (error) => error.code === 'no-servers');
});

test('§10.12 the passkeys list is read as the servers have it now, not from a copy this device kept', async () => {
  const servers = fakeServers();
  const a = await passkeyAccount(servers);
  await a.store.publishPasskeys(a.passkeys, a.record, a.keys);
  const second = await addPasskey(a.passkeys, { account: a.record, keys: a.keys, rp: 'peer.ooo', id: b64url(crypto.getRandomValues(new Uint8Array(16))), salt: newPasskeySalt(), secret: crypto.getRandomValues(new Uint8Array(32)), label: 'Air', now: 50 });
  await a.store.publishPasskeys(second, a.record, a.keys);
  // A device whose room kept the first list: retrieve answers from that copy, fetch asks the servers.
  const stale = structuredClone(a.passkeys);
  const pro = async (name, options) => {
    const room = await servers.open(name, options);
    return Object.assign(Object.create(room), {
      serverCount: () => 1,
      retrieve: async (space, key) => (key === 'passkeys' ? { value: stale } : room.retrieve(space, key)),
      fetch: async (space, key) => room.retrieve(space, key),
    });
  };
  const page = createAccountStore({ open: pro });
  assert.equal((await page.findPasskeys(a.record)).copies.length, 2, 'both devices, as on the servers');
});
