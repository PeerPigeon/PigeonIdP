// Spec chapter 10: passkeys. Each test names the section whose MUST it proves.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRandomPair, signMessage } from 'unsea';

import { createAccountRecord, updateAccountRecord } from '../records.js';
import {
  addPasskey, removePasskey, openWithPasskey, verifyPasskeysRecord, currentPasskeys, passkeysSignedText,
  userHandle, passkeyUserRecord, checkPasskeyUser, newPasskeySalt, b64url, unb64url,
  createPasskey, getPasskeySecret, MAX_PASSKEYS, rpSalt,
} from '../passkeys.js';

const NS = 'pigeon-chess';
const RP = 'peer.ooo';
const secretOf = () => crypto.getRandomValues(new Uint8Array(32));
const credId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

async function account(alias = 'Dan') {
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias, namespace: NS, keys, password: 'Correct-Horse-9' });
  return { keys, record };
}
async function withPasskey(a, { id = credId(), secret = secretOf(), salt = newPasskeySalt(), label = "Dan's phone" } = {}) {
  const rec = await addPasskey(null, { account: a.record, keys: a.keys, rp: RP, id, salt, secret, label, now: 1000 });
  return { rec, id, secret, salt };
}
const resign = async (rec, keys) => ({ ...rec, sig: await signMessage(passkeysSignedText(rec), keys) });

test('§10.2 §10.4 §10.7 a passkey opens the account, with the account\'s own keys', async () => {
  const a = await account();
  const { rec, id, secret } = await withPasskey(a);
  assert.equal(await verifyPasskeysRecord(rec, a.record), true);
  const keys = await openWithPasskey(rec, a.record, id, secret);
  assert.equal(keys.pub, a.keys.pub);
  assert.equal(keys.priv, a.keys.priv);
  assert.equal(keys.qpub, a.record.qpub);
  assert.equal(keys.kpub, a.record.kpub);
  assert.equal(rec.copies[0].label, "Dan's phone");
  assert.equal(unb64url(rec.copies[0].iv).length, 12);
});

test('§10.7 another secret, or another passkey, does not open it', async () => {
  const a = await account();
  const { rec, id } = await withPasskey(a);
  await assert.rejects(openWithPasskey(rec, a.record, id, secretOf()));
  await assert.rejects(openWithPasskey(rec, a.record, credId(), secretOf()), /not one of the account/);
});

test('§10.7 keys that are not the account\'s are refused even when they open', async () => {
  const a = await account();
  const other = await account('Mallory');
  // A copy sealed (correctly, for this context) with someone else's keys.
  const id = credId(), secret = secretOf(), salt = newPasskeySalt();
  const forged = await addPasskey(null, { account: other.record, keys: other.keys, rp: RP, id, salt, secret, now: 1 });
  const swapped = { ...(await withPasskey(a, { id, secret, salt })).rec };
  // Seal Mallory's keys under Dan's context by re-running the sealing with Dan's context but Mallory's keys.
  const { sealWithPasskey } = await import('../passkeys.js');
  const sealed = await sealWithPasskey(other.keys, secret, { rp: RP, namespace: NS, alias: 'Dan', pub: a.keys.pub, id });
  swapped.copies = [{ ...swapped.copies[0], ...sealed }];
  await assert.rejects(openWithPasskey(swapped, a.record, id, secret), /do not match/);
  assert.ok(forged);
});

test('§10.4 the sealing is bound to the account and the passkey (rp, namespace, name, pub, id)', async () => {
  const a = await account();
  const { rec, id, secret } = await withPasskey(a);
  await assert.rejects(openWithPasskey({ ...rec, rp: 'evil.example' }, a.record, id, secret));
  const moved = { ...rec, copies: [{ ...rec.copies[0], id: credId() }] };
  await assert.rejects(openWithPasskey(moved, a.record, moved.copies[0].id, secret));
});

test('§10.5 every changed signed field is refused', async () => {
  const a = await account();
  const { rec } = await withPasskey(a);
  const c = rec.copies[0];
  for (const changed of [
    { ...rec, rp: 'peer.ooo.evil' },
    { ...rec, seq: rec.seq + 1 },
    { ...rec, updated: rec.updated + 1 },
    { ...rec, alias: 'dan2' },
    { ...rec, copies: [{ ...c, label: 'other' }] },
    { ...rec, copies: [{ ...c, salt: newPasskeySalt() }] },
    { ...rec, copies: [{ ...c, created: c.created + 1 }] },
    { ...rec, copies: [] },
  ]) assert.equal(await verifyPasskeysRecord(changed, a.record), false, JSON.stringify(changed).slice(0, 80));
});

test('§10.5 a record for another account, or signed by another key, is refused', async () => {
  const a = await account();
  const b = await account('Bob');
  const { rec } = await withPasskey(a);
  assert.equal(await verifyPasskeysRecord(rec, b.record), false);
  assert.equal(await verifyPasskeysRecord({ ...rec, pub: b.keys.pub }, a.record), false);
  assert.equal(await verifyPasskeysRecord(await resign(rec, b.keys), a.record), false);
});

test('§10.5 a classic-only signature is refused', async () => {
  const a = await account();
  const { rec } = await withPasskey(a);
  const classic = { ...rec, sig: await signMessage(passkeysSignedText(rec), a.keys.priv) };
  assert.equal(await verifyPasskeysRecord(classic, a.record), false);
});

test('§10.5 shape: version, rp, copies, lengths, duplicates, size', async () => {
  const a = await account();
  const { rec } = await withPasskey(a);
  const c = rec.copies[0];
  const bad = [
    { ...rec, v: 2 },
    { ...rec, rp: 'Peer.ooo' },
    { ...rec, rp: '.peer.ooo' },
    { ...rec, rp: 'peer.ooo.' },
    { ...rec, rp: 'x'.repeat(254) },
    { ...rec, rp: '' },
    { ...rec, copies: 'no' },
    { ...rec, copies: [{ ...c, id: 'has=padding' }] },
    { ...rec, copies: [{ ...c, id: 'A'.repeat(1367) }] },
    { ...rec, copies: [{ ...c, salt: b64url(new Uint8Array(31)) }] },
    { ...rec, copies: [{ ...c, iv: b64url(new Uint8Array(16)) }] },
    { ...rec, copies: [{ ...c, data: '' }] },
    { ...rec, copies: [{ ...c, created: 'then' }] },
    { ...rec, copies: [{ ...c, label: 'x'.repeat(65) }] },
    { ...rec, copies: [c, c] },
    { ...rec, copies: Array.from({ length: MAX_PASSKEYS + 1 }, () => ({ ...c, id: credId() })) },
    { ...rec, seq: 0 },
    { ...rec, seq: 1.5 },
    { ...rec, updated: Infinity },
    { ...rec, sig: 5 },
    { ...rec, padding: 'x'.repeat(64 * 1024) },
  ];
  for (const [i, r] of bad.entries()) {
    // Re-signed with the account's own keys, so only the shape can fail it (a bad sig is tested unsigned).
    const signed = 'sig' in r && typeof r.sig !== 'string' ? r : await resign(r, a.keys);
    assert.equal(await verifyPasskeysRecord(signed, a.record), false, `case ${i}: ${JSON.stringify(r).slice(0, 100)}`);
  }
  assert.equal(await verifyPasskeysRecord(await resign(rec, a.keys), a.record), true, 'the original, re-signed, passes');
});

test('§10.5 a version 1 account has no passkeys', async () => {
  const keys = await generateRandomPair();
  const legacy = await createAccountRecord({ alias: 'Old', namespace: NS, keys: { pub: keys.pub, priv: keys.priv, epub: keys.epub, epriv: keys.epriv }, password: 'pw', legacy: true });
  const pq = await account('Old');
  const { rec } = await withPasskey(pq);
  assert.equal(await verifyPasskeysRecord({ ...rec, pub: legacy.pub }, legacy), false);
  await assert.rejects(addPasskey(null, { account: legacy, keys, rp: RP, id: credId(), salt: newPasskeySalt(), secret: secretOf() }));
});

test('§10.5 the passkeys record still checks against the account\'s later record (same keys)', async () => {
  const a = await account();
  const { rec, id, secret } = await withPasskey(a);
  const next = await updateAccountRecord(a.record, { keys: a.keys, password: 'New-Password-1', now: Date.now() + 10 });
  assert.equal(await verifyPasskeysRecord(rec, next), true);
  assert.equal((await openWithPasskey(rec, next, id, secret)).pub, a.keys.pub);
});

test('§10.6 §10.10 adding and removing raise seq and updated; the higher seq is current', async () => {
  const a = await account();
  const first = await withPasskey(a);
  const second = await addPasskey(first.rec, { account: a.record, keys: a.keys, rp: RP, id: credId(), salt: newPasskeySalt(), secret: secretOf(), label: 'Laptop', now: 500 });
  assert.equal(second.seq, 2);
  assert.ok(second.updated > first.rec.updated);
  assert.equal(second.copies.length, 2);
  assert.equal(await verifyPasskeysRecord(second, a.record), true);
  const third = await removePasskey(second, { account: a.record, keys: a.keys, id: first.id, now: 1 });
  assert.equal(third.seq, 3);
  assert.ok(third.updated > second.updated);
  assert.deepEqual(third.copies.map((c) => c.label), ['Laptop']);
  assert.equal(await verifyPasskeysRecord(third, a.record), true);
  assert.equal(currentPasskeys(second, third), third);
  assert.equal(currentPasskeys(third, second), third);
  assert.equal(currentPasskeys(null, second), second);
  // A removed passkey can't open the newer record.
  await assert.rejects(openWithPasskey(third, a.record, first.id, first.secret));
});

test('§10.10 only the account\'s keys add a passkey, under one relying party', async () => {
  const a = await account();
  const b = await account('Bob');
  await assert.rejects(addPasskey(null, { account: a.record, keys: b.keys, rp: RP, id: credId(), salt: newPasskeySalt(), secret: secretOf() }), /not the account/);
  const { rec } = await withPasskey(a);
  await assert.rejects(addPasskey(rec, { account: a.record, keys: a.keys, rp: 'other.example', id: credId(), salt: newPasskeySalt(), secret: secretOf() }), /belong to peer.ooo/);
});

test('§10.8 the user handle is SHA-256 of the namespace and name key, and its record checks both ways', async () => {
  const h = await userHandle(NS, ' Dan ');
  const want = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pigeonidp-user-v1|${NS}|dan`)));
  assert.deepEqual(h, want);
  assert.equal(h.length, 32);
  const { key, value } = await passkeyUserRecord(NS, 'Dan');
  assert.match(key, /^user\/[0-9a-f]{64}$/);
  assert.deepEqual(await checkPasskeyUser(h, value), { namespace: NS, alias: 'Dan' });
  assert.deepEqual(await checkPasskeyUser(key.slice(5), value), { namespace: NS, alias: 'Dan' });
  // A record naming someone else under this handle is refused.
  assert.equal(await checkPasskeyUser(h, { v: 1, namespace: NS, alias: 'Mallory' }), null);
  assert.equal(await checkPasskeyUser(h, { v: 2, namespace: NS, alias: 'Dan' }), null);
  assert.equal(await checkPasskeyUser(h, null), null);
});

// A stand-in for the browser's WebAuthn: a PRF that is HMAC-SHA256 of the salt under a key per passkey.
function fakeAuthenticator({ prfAtCreate = true } = {}) {
  const passkeys = new Map();
  const prf = async (key, salt) => new Uint8Array(await crypto.subtle.sign('HMAC', key, salt));
  const asked = [];
  return {
    asked,
    async create({ publicKey }) {
      asked.push({ create: publicKey });
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      passkeys.set(b64url(rawId), { key, rp: publicKey.rp.id, user: publicKey.user.id });
      const first = prfAtCreate ? await prf(key, publicKey.extensions.prf.eval.first) : undefined;
      return { rawId: rawId.buffer, getClientExtensionResults: () => ({ prf: first ? { enabled: true, results: { first: first.buffer } } : { enabled: true } }) };
    },
    async get({ publicKey }) {
      asked.push({ get: publicKey });
      const allowed = publicKey.allowCredentials.map((c) => b64url(new Uint8Array(c.id)));
      const id = allowed[0] ?? [...passkeys.keys()].find((k) => passkeys.get(k).rp === publicKey.rpId);
      const pk = passkeys.get(id);
      if (!pk || pk.rp !== publicKey.rpId) throw new Error('NotAllowedError');
      const salt = publicKey.extensions?.prf?.evalByCredential?.[id]?.first ?? publicKey.extensions?.prf?.eval?.first;
      const first = salt ? await prf(pk.key, salt) : undefined;
      return {
        rawId: unb64url(id).buffer,
        response: { userHandle: pk.user.buffer ?? pk.user },
        getClientExtensionResults: () => ({ prf: first ? { results: { first: first.buffer } } : {} }),
      };
    },
  };
}

test('§10.8 §10.9 make a passkey, then sign in with it, with and without a name', async () => {
  const a = await account();
  const auth = fakeAuthenticator();
  const made = await createPasskey({ rp: RP, namespace: NS, alias: 'Dan', credentials: auth });
  const create = auth.asked[0].create;
  assert.equal(create.rp.id, RP);
  assert.deepEqual(new Uint8Array(create.user.id), await userHandle(NS, 'Dan'));
  assert.equal(create.user.name, 'Dan');
  assert.ok(create.extensions.prf, 'asks for PRF');
  const rec = await addPasskey(null, { account: a.record, keys: a.keys, rp: RP, ...made, label: 'Phone' });

  // With a name: the record's copies, each with its own salt.
  const got = await getPasskeySecret({ rp: RP, copies: rec.copies, credentials: auth });
  assert.equal(got.id, made.id);
  assert.equal((await openWithPasskey(rec, a.record, got.id, got.secret)).pub, a.keys.pub);
  const ask = auth.asked.at(-1).get;
  assert.equal(ask.rpId, RP);
  assert.deepEqual(new Uint8Array(ask.extensions.prf.evalByCredential[made.id].first), unb64url(made.salt));

  // §10.13 Without a name: one prompt gives the handle and, with the relying party's salt, the secret.
  const blind = await getPasskeySecret({ rp: RP, credentials: auth });
  const { value } = await passkeyUserRecord(NS, 'Dan');
  assert.deepEqual(await checkPasskeyUser(blind.userHandle, value), { namespace: NS, alias: 'Dan' });
  assert.equal(made.salt, await rpSalt(RP), 'made with the relying party\'s salt');
  assert.equal((await openWithPasskey(rec, a.record, blind.id, blind.secret)).pub, a.keys.pub);
  assert.equal(auth.asked.filter((x) => x.get).length, 2, 'one prompt each time');
});

test('§10.9 a browser that gives the secret only on use still makes a usable passkey', async () => {
  const a = await account();
  const auth = fakeAuthenticator({ prfAtCreate: false });
  const made = await createPasskey({ rp: RP, namespace: NS, alias: 'Dan', credentials: auth });
  const rec = await addPasskey(null, { account: a.record, keys: a.keys, rp: RP, ...made });
  const got = await getPasskeySecret({ rp: RP, copies: rec.copies, credentials: auth });
  assert.equal((await openWithPasskey(rec, a.record, got.id, got.secret)).pub, a.keys.pub);
});

test('§10.9 a passkey with no PRF fails with no-prf', async () => {
  const auth = {
    async create() { return { rawId: new Uint8Array(8).buffer, getClientExtensionResults: () => ({}) }; },
    async get() { return { rawId: new Uint8Array(8).buffer, response: {}, getClientExtensionResults: () => ({}) }; },
  };
  await assert.rejects(createPasskey({ rp: RP, namespace: NS, alias: 'Dan', credentials: auth }), (e) => e.code === 'no-prf');
});

test('§10.13 the relying party\'s salt is SHA-256 of pigeonidp-prf-v1|<rp>', async () => {
  const want = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pigeonidp-prf-v1|peer.ooo'))));
  assert.equal(await rpSalt('peer.ooo'), want);
  assert.notEqual(await rpSalt('other.example'), want);
});

test('§10.10 a device may exclude the kept passkeys when making one, and by default excludes none (rev 9)', async () => {
  const auth = fakeAuthenticator();
  const kept = b64url(crypto.getRandomValues(new Uint8Array(16)));
  await createPasskey({ rp: RP, namespace: NS, alias: 'Dan', exclude: [kept], credentials: auth });
  const create = auth.asked[0].create;
  assert.deepEqual(create.excludeCredentials.map((c) => ({ type: c.type, id: b64url(new Uint8Array(c.id)) })), [{ type: 'public-key', id: kept }]);
  await createPasskey({ rp: RP, namespace: NS, alias: 'Dan', credentials: auth });
  assert.deepEqual(auth.asked.at(-1).create.excludeCredentials, [], 'each device may have its own passkey');
});
