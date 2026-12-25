/**
 * Passkeys (spec chapter 10): an account's keys sealed once more per passkey, with the 32-byte secret
 * the passkey gives for a salt (WebAuthn's `prf` extension), in a signed record beside the account
 * record. A person then signs in with the passkey alone: on a device that keeps it, or by scanning a
 * QR code with the phone that keeps it. The account record (chapter 2) is unchanged.
 *
 * The record functions are plain (Node and browsers); `createPasskey` and `getPasskeySecret` call the
 * browser's WebAuthn.
 */

import { signMessage, verifyMessage, upgradePair, getSubtle } from 'unsea';
import { aliasKey, validAlias, verifyAccountRecord, RECORD_VERSION } from './records.js';

/** Where an account's passkeys record is: this key, `public` space, in its own room (§10.1). */
export const PASSKEYS_KEY = 'passkeys';
/** Write-once handle → name records (§10.8). */
export const PASSKEY_USERS_ROOM = 'pigeonidp/passkey-users';
export const PASSKEYS_VERSION = 1;
export const MAX_PASSKEYS = 32;
export const MAX_PASSKEYS_BYTES = 64 * 1024;
const MAX_ID_CHARS = 1366;
const MAX_LABEL = 64;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// base64url without padding (§10.2).
export function b64url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = '';
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('not base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}
const isB64url = (text, { bytes, maxChars } = {}) => {
  try {
    if (typeof text !== 'string' || !text) return false;
    if (maxChars && text.length > maxChars) return false;
    const raw = unb64url(text);
    if (b64url(raw) !== text) return false; // canonical, no padding
    return bytes === undefined || raw.length === bytes;
  } catch { return false; }
};

/** The exact bytes signed (§10.3). */
export function passkeysSignedText(record) {
  return JSON.stringify([
    'pigeonidp-passkeys',
    record.v,
    record.namespace,
    aliasKey(record.alias),
    record.alias,
    record.pub,
    record.rp,
    Array.isArray(record.copies) ? record.copies.map((c) => [c?.id, c?.salt, c?.iv, c?.data, c?.created, c?.label]) : record.copies,
    record.updated,
    record.seq,
  ]);
}

/** WebAuthn user.id for an account: SHA-256 of `pigeonidp-user-v1|<namespace>|<aliasKey>` (§10.8). */
export async function userHandle(namespace, alias) {
  const hash = await getSubtle().digest('SHA-256', encoder.encode(`pigeonidp-user-v1|${namespace}|${aliasKey(alias)}`));
  return new Uint8Array(hash);
}
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The write-once handle → name record (§10.8): `{ key, value }` for PASSKEY_USERS_ROOM's `frozen` space. */
export async function passkeyUserRecord(namespace, alias) {
  return { key: `user/${hex(await userHandle(namespace, alias))}`, value: { v: 1, namespace, alias } };
}

/** The name a handle stands for, from its record, or null when the record doesn't hash to it (§10.8). */
export async function checkPasskeyUser(handle, value) {
  try {
    if (!value || value.v !== 1 || typeof value.namespace !== 'string' || !validAlias(value.alias)) return null;
    const want = handle instanceof Uint8Array ? hex(handle) : String(handle).toLowerCase();
    return hex(await userHandle(value.namespace, value.alias)) === want ? { namespace: value.namespace, alias: value.alias } : null;
  } catch { return null; }
}

// The sealing key (§10.4): HKDF-SHA256(secret, 'pigeonidp-passkey-v1', '<rp>|<namespace>|<aliasKey>|<pub>|<id>').
async function sealingKey(secret, { rp, namespace, alias, pub, id }, usage) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new Error('a passkey secret is 32 bytes');
  const base = await getSubtle().importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return getSubtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('pigeonidp-passkey-v1'), info: encoder.encode(`${rp}|${namespace}|${aliasKey(alias)}|${pub}|${id}`) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

// What is sealed: the same as a version 2 account (§3.2).
const secretPart = (keys) => ({ pub: keys.pub, priv: keys.priv, epub: keys.epub ?? null, epriv: keys.epriv ?? null, qpriv: keys.qpriv, kpriv: keys.kpriv });

/** Seal an account's keys with a passkey's secret: `{ iv, data }` (§10.4). */
export async function sealWithPasskey(keys, secret, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await sealingKey(secret, context, 'encrypt');
  const data = await getSubtle().encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(secretPart(keys))));
  return { iv: b64url(iv), data: b64url(data) };
}

/** A new random PRF salt for a passkey: 32 bytes, base64url (§10.2). */
export const newPasskeySalt = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** The relying party's salt (§10.13): SHA-256 of `pigeonidp-prf-v1|<rp>`, base64url. */
export async function rpSalt(rp) {
  return b64url(new Uint8Array(await getSubtle().digest('SHA-256', encoder.encode(`pigeonidp-prf-v1|${rp}`))));
}

/** Check a passkeys record against the account's current record (§10.5). */
export async function verifyPasskeysRecord(record, account) {
  try {
    if (!record || typeof record !== 'object' || !account) return false;
    if (JSON.stringify(record).length > MAX_PASSKEYS_BYTES) return false;
    if (record.v !== PASSKEYS_VERSION) return false;
    if (account.v !== RECORD_VERSION) return false; // a version 1 account has none
    if (record.namespace !== account.namespace || aliasKey(record.alias) !== aliasKey(account.alias) || record.pub !== account.pub) return false;
    if (typeof record.rp !== 'string' || record.rp.length < 1 || record.rp.length > 253 || !/^[a-z0-9.-]+$/.test(record.rp) || record.rp.startsWith('.') || record.rp.endsWith('.')) return false;
    if (!Array.isArray(record.copies) || record.copies.length > MAX_PASSKEYS) return false;
    const ids = new Set();
    for (const c of record.copies) {
      if (!c || typeof c !== 'object') return false;
      if (!isB64url(c.id, { maxChars: MAX_ID_CHARS })) return false;
      if (!isB64url(c.salt, { bytes: 32 }) || !isB64url(c.iv, { bytes: 12 }) || !isB64url(c.data)) return false;
      if (!Number.isFinite(c.created) || typeof c.label !== 'string' || c.label.length > MAX_LABEL) return false;
      if (ids.has(c.id)) return false;
      ids.add(c.id);
    }
    if (!Number.isSafeInteger(record.seq) || record.seq < 1 || !Number.isFinite(record.updated)) return false;
    if (typeof record.sig !== 'string') return false;
    if (!(await verifyAccountRecord(account))) return false;
    return await verifyMessage(passkeysSignedText(record), record.sig, { pub: account.pub, qpub: account.qpub });
  } catch {
    return false;
  }
}

/** Of two valid passkeys records, the current one (§10.6). */
export const currentPasskeys = (a, b) => (!a ? b : !b ? a : b.seq > a.seq ? b : a);

async function signPasskeys(record, keys) {
  return { ...record, sig: await signMessage(passkeysSignedText(record), keys) };
}

/**
 * The next passkeys record with one passkey added (§10.10). `previous` is the current record or null;
 * `keys` the account's (signed in); `secret` the passkey's PRF output for `salt`.
 */
export async function addPasskey(previous, { account, keys, rp, id, salt, secret, label = '', now = Date.now() }) {
  if (account.v !== RECORD_VERSION) throw new Error('a version 1 account must move to post-quantum keys first');
  if (keys.pub !== account.pub || keys.qpub !== account.qpub) throw new Error('these keys are not the account\'s');
  if (previous && previous.rp !== rp) throw new Error(`this account's passkeys belong to ${previous.rp}`);
  const copies = (previous?.copies || []).filter((c) => c.id !== id);
  if (copies.length >= MAX_PASSKEYS) throw new Error(`at most ${MAX_PASSKEYS} passkeys`);
  const sealed = await sealWithPasskey(keys, secret, { rp, namespace: account.namespace, alias: account.alias, pub: account.pub, id });
  copies.push({ id, salt, iv: sealed.iv, data: sealed.data, created: now, label: String(label).slice(0, MAX_LABEL) });
  return signPasskeys({
    v: PASSKEYS_VERSION, namespace: account.namespace, alias: account.alias, pub: account.pub, rp, copies,
    updated: Math.max(now, (previous?.updated ?? 0) + 1), seq: (previous?.seq ?? 0) + 1,
  }, keys);
}

/** The next passkeys record with one passkey taken out (§10.10). */
export async function removePasskey(previous, { account, keys, id, now = Date.now() }) {
  if (keys.pub !== account.pub || keys.qpub !== account.qpub) throw new Error('these keys are not the account\'s');
  const { sig: _sig, ...rest } = previous;
  return signPasskeys({ ...rest, copies: previous.copies.filter((c) => c.id !== id), updated: Math.max(now, previous.updated + 1), seq: previous.seq + 1 }, keys);
}

/** Open the copy for credential `id` with its secret: the account's keys, checked against its record (§10.7, §10.9). */
export async function openWithPasskey(record, account, id, secret) {
  const copy = record.copies.find((c) => c.id === id);
  if (!copy) throw new Error('this passkey is not one of the account\'s');
  const key = await sealingKey(secret, { rp: record.rp, namespace: account.namespace, alias: account.alias, pub: account.pub, id }, 'decrypt');
  const plain = await getSubtle().decrypt({ name: 'AES-GCM', iv: unb64url(copy.iv) }, key, unb64url(copy.data));
  const keys = upgradePair(JSON.parse(decoder.decode(plain)));
  if (keys?.pub !== account.pub || keys?.qpub !== account.qpub || keys?.kpub !== account.kpub) {
    throw new Error('the passkey\'s keys do not match the account');
  }
  return keys;
}

// ---- The browser's WebAuthn (§10.8, §10.9) --------------------------------------------------------

/**
 * Make a passkey for an account, in a browser, and get its secret for a new salt. Returns
 * `{ id, salt, secret }`, or throws with `.code` 'no-prf' when the passkey gives no secret.
 */
export async function createPasskey({ rp, rpName = rp, namespace, alias, salt = null, exclude = [], credentials = globalThis.navigator?.credentials } = {}) {
  salt ??= await rpSalt(rp); // §10.13
  const saltBytes = unb64url(salt);
  const created = await credentials.create({
    publicKey: {
      rp: { id: rp, name: rpName },
      user: { id: await userHandle(namespace, alias), name: String(alias).trim(), displayName: String(alias).trim() },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      // Passkeys to make no second of (§10.10, rev 9), when the caller asks: a password manager already
      // holding one of them refuses to make another. By default none: each device may have its own.
      excludeCredentials: exclude.map((id) => ({ type: 'public-key', id: unb64url(id) })),
      extensions: { prf: { eval: { first: saltBytes } } },
    },
  });
  const id = b64url(new Uint8Array(created.rawId));
  let first = created.getClientExtensionResults?.()?.prf?.results?.first;
  // Some browsers give the secret only when the passkey is used, not when it is made: ask once more.
  if (!first) first = (await getPasskeySecret({ rp, copies: [{ id, salt }], credentials })).secret;
  if (!first) throw Object.assign(new Error('this passkey gives no secret (no PRF)'), { code: 'no-prf' });
  return { id, salt, secret: new Uint8Array(first) };
}

/**
 * Use a passkey: `copies` from the account's passkeys record (none, to let the person pick any of
 * the site's passkeys, with the relying party's salt, §10.13). Returns `{ id, secret, userHandle }`; `secret`
 * is for the copy's salt (or the relying party's), null when the passkey gave none.
 */
export async function getPasskeySecret({ rp, copies = [], mediation, credentials = globalThis.navigator?.credentials } = {}) {
  const evalByCredential = Object.fromEntries(copies.map((c) => [c.id, { first: unb64url(c.salt) }]));
  const got = await credentials.get({
    ...(mediation ? { mediation } : {}),
    publicKey: {
      rpId: rp,
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: copies.map((c) => ({ type: 'public-key', id: unb64url(c.id) })),
      userVerification: 'required',
      // §10.13: with no copies (no name yet), the relying party's salt for whichever passkey is picked.
      extensions: { prf: copies.length ? { evalByCredential } : { eval: { first: unb64url(await rpSalt(rp)) } } },
    },
  });
  const first = got.getClientExtensionResults?.()?.prf?.results?.first;
  return {
    id: b64url(new Uint8Array(got.rawId)),
    secret: first ? new Uint8Array(first) : null,
    userHandle: got.response?.userHandle ? new Uint8Array(got.response.userHandle) : null,
  };
}
