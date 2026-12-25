/**
 * Accounts kept on the mesh's storage servers (PigeonFS), not on relays.
 *
 * Any PeerPigeon app finds any account here, whatever relay it is on:
 *
 *   - **The name.** A write-once record in one shared room (ACCOUNTS_ROOM), `name/<namespace>/<alias key>`,
 *     holding the account's first record. The first claim for a name is the only one: the storage servers
 *     keep a write-once record as it was first written, and so do peers. A claim proves itself (the record
 *     inside is signed by the account's own key), so anyone holding a record can claim its name for it:
 *     that is how accounts move over from relays.
 *   - **Changes** (a new password, the move to post-quantum keys) go in the account's own room, which only
 *     its key can write to (an owned room: the servers take nothing else in it). The newest record there
 *     by the same key wins; once a name has post-quantum keys, only records with those keys count.
 *
 * Nothing here sees a password or a private key: records carry the keys sealed with the password.
 *
 *   import { createAccountStore } from 'pigeonidp/accounts';
 *   const accounts = createAccountStore({ open: (room, options) => node.openStorage(room, options) });
 *   await accounts.publish(record, keys);            // 'ok' | 'taken'
 *   const record = await accounts.find('pigeon-chess', 'alice');
 *
 * `open(room, { owner, signingKeys })` opens a PeerPigeon storage room kept on the storage servers
 * (PeerPigeonNode.openStorage does).
 */
import { aliasKey, compareAccountRecords, verifyAccountRecord } from './records.js';
import { PASSKEYS_KEY, PASSKEY_USERS_ROOM, verifyPasskeysRecord, currentPasskeys, passkeyUserRecord, checkPasskeyUser } from './passkeys.js';

/** The shared room that holds every name. */
export const ACCOUNTS_ROOM = 'pigeonidp/accounts';
/** An account's own room: only its key writes there. */
export const accountRoom = (namespace) => `pigeonidp/account/${namespace}`;
export const nameKey = (namespace, alias) => `name/${namespace}/${aliasKey(alias)}`;

const RECORD_KEY = 'record';

/** How long a room may take to link to a storage server before the store refuses it (§4.5). */
export const LINK_MS = 30000;

export function createAccountStore({ open: openRoom, timeoutMs = 5000, linkMs = LINK_MS } = {}) {
  if (typeof openRoom !== 'function') throw new Error('createAccountStore needs open(room, options)');
  const open = openRoom;
  // §4.5: what is kept goes through a room linked to a storage server. A room opened before the page's
  // link to the servers is up keeps what is written in that page alone, and reads its own copy back: an
  // account "kept" there is on no server, and no other app or device finds it. Waits up to linkMs.
  const linked = async (storage) => {
    if (typeof storage?.serverCount !== 'function') return storage;
    const deadline = Date.now() + Math.max(0, Number(linkMs) || 0);
    while (!(storage.serverCount() >= 1)) {
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('No storage server could be reached. Try again in a moment.'), { code: 'no-servers' });
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return storage;
  };
  const unlinked = (storage) => typeof storage?.serverCount === 'function' && !(storage.serverCount() >= 1);
  let names = null;
  const namesRoom = () => (names ??= Promise.resolve(open(ACCOUNTS_ROOM, {})).catch((error) => { names = null; throw error; }));

  const read = async (storage, space, key) => {
    const found = await storage.retrieve(space, key, { timeoutMs }).catch(() => null);
    return found?.value ?? null;
  };

  /** The record that claimed a name (verified), or null. */
  async function claimOf(namespace, alias) {
    const claim = await read(await namesRoom(), 'frozen', nameKey(namespace, alias));
    const record = claim?.record;
    if (!record || !(await verifyAccountRecord(record))) return null;
    return record.namespace === namespace && aliasKey(record.alias) === aliasKey(alias) ? record : null;
  }

  /** The newest record in the account's own room, if it follows on from the claim. */
  async function latest(claimed) {
    let room = null;
    try {
      room = await open(accountRoom(claimed.namespace), { owner: claimed.pub, signingKeys: null });
      const record = await read(room, 'public', RECORD_KEY);
      if (!record || !(await verifyAccountRecord(record))) return claimed;
      if (record.namespace !== claimed.namespace || aliasKey(record.alias) !== aliasKey(claimed.alias)) return claimed;
      return compareAccountRecords(claimed, record) === 'accept' ? record : claimed;
    } catch {
      return claimed;
    } finally {
      await room?.close?.().catch?.(() => {});
    }
  }

  /** The account's newest verified record, or null when nobody has the name. waitMs: keep asking that long. */
  async function find(namespace, alias, { waitMs = 0 } = {}) {
    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    for (;;) {
      const claimed = await claimOf(namespace, alias);
      if (claimed) return latest(claimed);
      if (Date.now() >= deadline) {
        // §4.6: "nobody has the name" only from a room linked to a server; without one, wait for a link,
        // ask once more, and say no-servers if none comes, rather than call an account missing.
        const room = await namesRoom();
        if (!unlinked(room)) return null;
        await linked(room);
        const again = await claimOf(namespace, alias);
        return again ? latest(again) : null;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  /**
   * Keep a record: claims its name when nobody has, and with its keys (`keys`, the account's pair) puts a
   * newer record in the account's room. 'taken': the name is another key's. Without keys only the name is
   * claimed (moving a record over from elsewhere).
   */
  async function publish(record, keys = null) {
    if (!(await verifyAccountRecord(record))) throw new Error('not a valid account record');
    const { namespace, alias } = record;
    let claimed = await claimOf(namespace, alias);
    if (!claimed) {
      // Read again once a server is linked: what this page could see alone is not the whole story (§4.5).
      const names = await linked(await namesRoom());
      claimed = await claimOf(namespace, alias);
      if (!claimed) {
        // requireServers (PeerPigeon storage §14.2): a claim no linked server took is not kept; an older
        // PeerPigeon ignores it and waits as before (waitForServers). A server refuses a frozen slot that
        // is someone else's too: the claim read below says which.
        let refused = null;
        await names.put('frozen', nameKey(namespace, alias), { v: 1, record }, { waitForServers: true, requireServers: true })
          .catch((error) => { if (error?.code === 'no-servers') refused = error; });
        claimed = await claimOf(namespace, alias); // whoever was first
        if (refused && (!claimed || compareAccountRecords(claimed, record) !== 'taken')) throw refused;
        if (!claimed) throw new Error('the storage servers did not take the name');
      }
    }
    if (compareAccountRecords(claimed, record) === 'taken') return 'taken';
    if (claimed === record || JSON.stringify(claimed) === JSON.stringify(record) || !keys) return 'ok';
    if (keys.pub !== record.pub || !keys.priv) throw new Error("the keys are not this record's");
    const now = await latest(claimed);
    const order = compareAccountRecords(now, record);
    if (order === 'taken') return 'taken';
    if (order === 'stale') return 'ok';
    const room = await open(accountRoom(namespace), { owner: record.pub, signingKeys: { pub: keys.pub, priv: keys.priv } });
    try {
      await linked(room);
      await room.put('public', RECORD_KEY, record, { waitForServers: true, requireServers: true });
    } finally {
      await room.close?.().catch?.(() => {});
    }
    return 'ok';
  }

  // ---- Passkeys (spec chapter 10, §10.12) ----

  /** The account's current passkeys record (verified against `account`, its current record), or null. */
  async function findPasskeys(account) {
    let room = null;
    try {
      room = await open(accountRoom(account.namespace), { owner: account.pub, signingKeys: null });
      return await readPasskeys(room, account);
    } catch (error) {
      // No storage server linked: neither found nor "none" (§10.12), so a page never shows an account as
      // having no passkeys when it only couldn't reach them (Dan, Dec 25: the iPhone said "No devices yet").
      if (error?.code === 'no-servers') throw error;
      return null;
    } finally {
      await room?.close?.().catch?.(() => {});
    }
  }

  // An account's passkeys record, never "none" from a room no storage server is linked to yet (§10.12, rev 8):
  // a device that added a passkey right after opening the page read none, wrote a record with only its own
  // copy over the account's, and the other device's passkey stopped opening it (Dan, Dec 25: "one account, two
  // different devices: that passkey isn't one of this account's").
  async function readPasskeys(room, account) {
    if (unlinked(room)) await linked(room);
    // As the servers have it now (PeerPigeon's fetch), not a copy this device kept from before: a device
    // showed only its own passkey and would have written its next list over the newer one (§10.12, Dan,
    // Dec 25: "the Pro doesn't show the Air I just added").
    const fresh = typeof room?.fetch === 'function' ? await room.fetch('public', PASSKEYS_KEY).catch(() => null) : null;
    const record = fresh?.value ?? await read(room, 'public', PASSKEYS_KEY);
    return record && (await verifyPasskeysRecord(record, account)) ? record : null;
  }

  /**
   * Keep a passkeys record (made with addPasskey or removePasskey) in the account's room, with the
   * account's keys. 'stale' when the room already has one with a seq as high. Also claims the
   * handle -> name record (§10.8), so a sign-in without a name finds this account.
   */
  async function publishPasskeys(record, account, keys) {
    if (!(await verifyPasskeysRecord(record, account))) throw new Error('not a valid passkeys record for this account');
    if (keys?.pub !== account.pub || !keys.priv) throw new Error("the keys are not this account's");
    const room = await open(accountRoom(account.namespace), { owner: account.pub, signingKeys: { pub: keys.pub, priv: keys.priv } });
    try {
      // The record it replaces is read through the linked room (§10.12), so a newer one is never written over.
      await linked(room);
      const now = await readPasskeys(room, account);
      if (now && currentPasskeys(now, record) === now && now.seq >= record.seq) return 'stale';
      await room.put('public', PASSKEYS_KEY, record, { waitForServers: true, requireServers: true });
    } finally {
      await room.close?.().catch?.(() => {});
    }
    await claimPasskeyUser(account.namespace, account.alias);
    return 'ok';
  }

  /** Write the handle -> name record (§10.8) unless it is there; anyone may, and only the right name fits. */
  async function claimPasskeyUser(namespace, alias) {
    const { key, value } = await passkeyUserRecord(namespace, alias);
    const room = await linked(await usersRoom());
    if (await read(room, 'frozen', key)) return 'ok';
    await room.put('frozen', key, value, { waitForServers: true, requireServers: true }).catch((error) => {
      if (error?.code === 'no-servers') throw error; // a frozen slot already taken is fine: it can only hold this name
    });
    // §10.12: read it back; a handle record that wasn't kept must not pass for one that was.
    const back = await read(room, 'frozen', key);
    if (!back || !(await checkPasskeyUser(key.slice('user/'.length), back))) {
      throw Object.assign(new Error("The passkey's sign-in record wasn't kept. Try again in a moment."), { code: 'not-kept' });
    }
    return 'ok';
  }

  /**
   * The account a passkey's user handle stands for: { namespace, alias }, or null (§10.8). waitMs: keep
   * asking that long. Never null from a room with no linked server: it waits for a link, asks once more,
   * and fails no-servers if none comes (as find, §4.6).
   */
  async function findPasskeyUser(handle, { waitMs = 0 } = {}) {
    const hex = handle instanceof Uint8Array ? [...handle].map((b) => b.toString(16).padStart(2, '0')).join('') : String(handle).toLowerCase();
    const look = async (room) => {
      const value = await read(room, 'frozen', `user/${hex}`);
      return value ? checkPasskeyUser(hex, value) : null;
    };
    const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
    for (;;) {
      const room = await usersRoom();
      const found = await look(room);
      if (found) return found;
      if (Date.now() >= deadline) {
        if (!unlinked(room)) return null;
        await linked(room);
        return look(room);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  let users = null;
  const usersRoom = () => (users ??= Promise.resolve(open(PASSKEY_USERS_ROOM, {})).catch((error) => { users = null; throw error; }));

  async function close() {
    const usersOpen = await users?.catch(() => null);
    users = null;
    await usersOpen?.close?.().catch?.(() => {});
    const room = await names?.catch(() => null);
    names = null;
    await room?.close?.().catch?.(() => {});
  }

  return { find, publish, findPasskeys, publishPasskeys, claimPasskeyUser, findPasskeyUser, close };
}
