# PigeonIdP specification

**Revision:** 9 (describes pigeonidp 1.0.x: `records.js`, `accounts.js`, `notify.js`; `passkeys.js`)
**Status:** normative for PigeonIdP and for every app or server that reads, checks or stores accounts
**Vectors:** [`vectors.json`](vectors.json), checked by `test/vectors.test.js`
**Builds on:** UnSea (`unsea/spec/unsea.md`): key pairs (§2), hybrid signatures (§3.3), password
encryption (§5). PeerPigeon storage: write-once (`frozen`) records and owned rooms.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are as in RFC 2119. Text marked *Note* is
not normative.

## Changelog

- **Revision 9:** §10.10, one account, as many passkeys as devices: each device may add its own, every copy
  is kept beside the others (never replaces them, §10.12), and a copy's label names its device; a device
  may exclude the kept passkeys when making one (Dec 25, 2026).
- **Revision 8:** §10.12, an account's passkeys record is read only through a room linked to a storage
  server, by a reader and by a writer checking what it replaces. A device that added a passkey right after
  its page opened read no record, wrote one with only its own copy, and the account's other passkey stopped
  opening it (Dec 25, 2026).
- **Revision 7:** §10.8, a passkey's owner is not called unknown from a room with no linked server (as
  §4.6), and §10.12, a handle record is read back after it is written. A sign-in without a name on a page
  that had just opened was told "that passkey isn't one of an account's here" before its rooms linked to a
  storage server (Dec 24, 2026).
- **Revision 6:** chapter 10 added: passkeys. An account's keys sealed once more per passkey, with the
  passkey's PRF secret, in a separate signed record beside the account record, so a person signs in with
  a passkey (on the same device, or by QR code from a phone) and no password. Additive: the account
  record (chapter 2) is unchanged, and an app that doesn't know chapter 10 reads accounts as before.
  Asked for by the maintainer on Dec 24, 2026, for PigeonOS's QR login: the relying party is the
  organization's domain (peer.ooo first), the sign-in page id.peer.ooo.
- **Revision 5:** chapter 9 added: an account's notification settings (each app on or off, banner,
  sound; do not disturb), one record every app and device reads, and the one rule that decides whether
  and how a notification shows. Asked for by the maintainer on Dec 23, 2026, for the Notifications app
  (notify.peer.ooo) and PigeonOS.
- **Revision 4:** §4.5 narrowed to what is kept, §4.6 added: reading an account needs no linked server
  (a record is checked by its signatures, wherever it comes from); saying that nobody has a name does.
  Revision 2 and 3 refused every read until a server linked, so an app whose page links slowly (the
  Console inside Loft) could not sign anyone in.
- **Revision 3:** §4.5, `publish` writes with PeerPigeon's `requireServers` and fails `no-servers` when a
  linked server refused the claim, not only when none was linked.
- **Revision 2:** §4.5, kept means on a storage server: the account store reads and writes only through
  rooms linked to one, and refuses (`no-servers`) rather than calling an account kept in one page alone.
- **Revision 1:** first written. Post-quantum accounts are required for everything new (§0).

---

## 0. Post-quantum is required

0.1 Every new account record MUST be version 2 (§2.1): post-quantum keys (`qpub`, `kpub`) and a hybrid
signature (UnSea §3.3), with keys sealed by Argon2id (UnSea §5.1).

0.2 Every update to an account MUST be version 2, whatever version it was before (§4.2). Once an account
has a version 2 record, no version 1 record and no other `qpub` may replace it (§4.3).

0.3 Version 1 records (P-256 only) MUST still verify and open, so existing accounts keep working. They
MUST NOT be written for new accounts. An account still on version 1 SHOULD be upgraded at its owner's
next sign-in (§4.4).

*Note (known gap):* `createAccountRecord({ legacy: true })` still writes a version 1 record. It exists
for tests and for re-creating old data, and MUST NOT be used for new accounts.

## 1. Names

1.1 An account is a **name** (`alias`) within a **namespace**, for example `alice` in `pigeon-chess`.

1.2 A name is looked up by its **key**: trimmed and lower-cased (`aliasKey`), so `Alice` and `alice`
are one account. The record keeps the name as written (trimmed): that is how it is shown.

1.3 A valid name key is 1 to 64 characters with no control characters (U+0000 to U+001F). A valid
namespace is the same, not lower-cased.

1.4 **A name belongs to the first key that claims it, for ever.** A claim (§4.1) MUST NOT be overwritten
or deleted by anyone, its owner included. Anything that could let a second claim win is a security bug.

## 2. Account records

2.1 **Version 2** (required for new records):

```
{ v: 2, namespace, alias, pub, qpub, epub, kpub,
  keys: { kdf: 'argon2id', m, t, p, salt, iv, data },
  created, updated, seq, sig }
```

| Field | What |
| --- | --- |
| `namespace`, `alias` | §1; `alias` trimmed |
| `pub`, `qpub`, `epub`, `kpub` | the account's public keys (UnSea §2.1); `pub` is its identity; `epub` may be null |
| `keys` | the account's secret keys, sealed with its password (§3) |
| `created`, `updated` | milliseconds since the epoch |
| `seq` | 1 for the first record, one more for each update (a safe integer) |
| `sig` | hybrid signature (UnSea §3.3) by the account's own pair over the signed text (§2.3) |

2.2 A whole record, as JSON, MUST NOT exceed 16 KiB (`MAX_RECORD_BYTES`).

2.3 **Signed text.** The signature covers exactly the JSON (as `JSON.stringify` writes it, no spaces)
of this array, in this order:

```
['pigeonidp-account', v, namespace, aliasKey(alias), alias, pub, qpub, epub, kpub,
 [keys.kdf, keys.m, keys.t, keys.p, keys.salt, keys.iv, keys.data],
 created, updated, seq]
```

Every field but `sig` is covered, so nothing in a record can change without its signature failing.
*Vectors:* `account.signedText`.

2.4 **Version 1** (read only, §0.3): `{ v: 1, namespace, alias, pub, epub, keys: { salt, iv, data },
created, updated, seq, sig }`. `sig` is a plain ECDSA signature (UnSea §3.2) by `pub` over
`['pigeonidp-account', v, namespace, aliasKey(alias), alias, pub, epub, [keys.salt, keys.iv, keys.data],
created, updated, seq]`. *Vectors:* `legacy`.

## 3. Keys at rest

3.1 No server, relay or peer other than the account's own device ever sees its password or a private
key in the clear. Keys MUST be sealed on the device before the record leaves it.

3.2 **Version 2:** `keys` is UnSea's password record (UnSea §5.1) without its `encrypted` and `v` fields.
It seals `{ pub, priv, epub, epriv, qpriv, kpriv }`: the private keys and the post-quantum seeds.
The post-quantum public keys are rebuilt from the seeds.

3.3 **Version 1:** `keys` is AES-256-GCM of the JSON key pair, under a key from PBKDF2-HMAC-SHA256 of
the password (100,000 iterations, 16-byte salt), with a 12-byte IV, all in standard base64.

3.4 **Opening** a record with its password MUST check that the keys inside match the record's public
keys (`pub`, and for version 2 `qpub` and `kpub`), and MUST fail otherwise. A wrong password MUST fail,
never return other keys.

## 4. Where accounts are kept

Accounts live on PeerPigeon's storage servers (PigeonFS), never on relays.

4.1 **The claim.** The room `pigeonidp/accounts` holds one write-once (`frozen`) record per name, at key
`name/<namespace>/<aliasKey>`, with value `{ v: 1, record }`, the account's first record. Storage
servers and peers MUST keep a write-once record as first written. A claim proves itself: anyone
holding a valid record MAY claim its name for it, which is how accounts move from elsewhere.
*Vectors:* `account.nameKey`.

4.2 **Changes** (a new password, the move to post-quantum keys) go in the account's own room,
`pigeonidp/account/<namespace>`, owned by the account's `pub`, so only that key can write there. The
record is at key `record`, in the `public` space. An update keeps `namespace`, `alias`, `pub` and
`created`, raises `seq` by one, sets `updated` later than before, and is always version 2 (§0.2).

4.3 **Which record is current** (`compareAccountRecords(existing, incoming)`, both already verified):
- nothing yet: **accept**;
- a different `pub`: **taken** (the name is another key's);
- `existing` is version 2 and `incoming` is version 1 or has another `qpub`: **taken** (no downgrade, no
  other post-quantum key);
- otherwise **accept** if `incoming.seq > existing.seq`, else **stale**.

4.4 **Finding an account** (`find(namespace, alias)`): read the claim. If it is valid and its namespace
and name key match what was asked, read the account's own room. Its record counts only if it is valid,
matches the namespace and name, and is **accept** against the claim (§4.3). Otherwise the claim is the
current record. Upgrading a version 1 account (`upgradeAccountRecord`): open it, add post-quantum keys
to its pair (`pub` unchanged), and publish the version 2 record signed with both.

4.5 **Kept means on a storage server.** The account store (`createAccountStore`) MUST write claims and
account records only through rooms linked to at least one storage server. When the storage it is given
reports how many servers a room is linked to (`serverCount()`), `publish` MUST wait for one (up to
`linkMs`, 30 s by default), MUST read the claim again once linked, and, if none links, MUST fail with an
error whose `code` is `no-servers`. It MUST write with PeerPigeon's `requireServers` (storage spec §14.2)
and MUST fail with `no-servers` when no linked server took the claim or the account's record, unless the
claim read after shows the name is another key's (then `'taken'`). It MUST NOT return `'ok'` for a claim
or record that is only in the page.
*Note:* PeerPigeon writes a record into the page first and sends it to the servers only while a link is
up; read back at once, it is the page's own copy. Accounts made that way were on no server, and every
other app said there was no such account (Dec 12, 2026).

4.6 **Reading, and saying nobody has a name.** `find` MAY return a record read from any copy: the page,
peers or servers (§5 checks it). It MUST NOT return null (nobody has the name) from a room with no linked
server: it MUST then wait for a link (up to `linkMs`), ask once more, and fail with `no-servers` if none
links.

## 5. Checking a record

5.1 Before trusting a name, a verifier MUST check all of the following (`verifyAccountRecord`), and
treat a record that fails any of them as absent:
- it is an object, at most 16 KiB as JSON (§2.2);
- `v` is 1 or 2;
- the name and namespace are valid (§1.3);
- `pub` and `sig` are non-empty strings;
- `keys.salt`, `keys.iv` and `keys.data` are strings;
- `seq` is a safe integer of at least 1;
- `created` and `updated` are finite numbers;
- for version 2: `qpub` and `kpub` are strings, `keys.kdf` is `argon2id`, and `sig` is a hybrid
  signature that verifies with `{ pub, qpub }` (UnSea §3.4: a classic-only signature MUST NOT pass);
- for version 1: `sig` is an ECDSA signature that verifies with `pub`.

5.2 A verifier MUST also check that the record's namespace and name key are the ones it looked up (a
valid record for another name proves nothing about this one).

5.3 Each check in §5.1 has a test with a record that fails it. *Vectors:* the tests change each signed
field of `account.record`, strip its post-quantum half, and relabel it as version 1; every one MUST fail.

## 6. Proving who you are to an app

*Note:* apps prove that a message or action came from an account by signing it with the account's
pair, and the receiver verifies that signature against the account's current record (§4.4). Loft also
vouches for an app's own key on an account's behalf. These are specified where they are made (each
app's spec, and Loft's) until a shared form is settled here.

## 7. SAML

*Note:* the SAML identity provider (`saml.js`) is described in `SAML.md`. It becomes a chapter of this
spec when it is next changed.

## 8. Test vectors

`spec/vectors.json`, made by `scripts/make-vectors.mjs` and checked by `test/vectors.test.js`, with and
without WebCrypto:
- `account`: a version 2 record, its exact signed text and its name key;
- `update`: the next record of the same account (a new password);
- `legacy`: a version 1 record and its signed text.

Records are signed with a randomized hybrid signature and sealed with a random salt, so the vectors are
checked by verifying, opening and comparing them, and by the exact signed text. A vector MUST NOT be
changed or removed; a format change adds vectors.

## 9. Notification settings

*Note:* an account decides, in one place, which of its apps may notify it and how: the Notifications app
(notify.peer.ooo) writes the settings, and every app reads them before it shows anything, on every
device. Decided by the maintainer (Dec 23, 2026): the settings hold only switches and times, never what a
notification says, and are not sealed, so the storage servers can hold back pushes for an app that is
off or during do not disturb.

9.1 **Where.** The settings are the record at key `settings`, in the `public` space of the room
`pigeonidp/notify`, owned by the account's `pub` (an owned room: only that key writes there). They MUST be
written only with the account's keys.

9.2 **The record.** `{ v: 1, apps, dnd, updated }`, at most 16 KiB as JSON:
- `apps`: an object whose keys are app ids (1 to 64 of `a-z 0-9 . _ -`). Each value is
  `{ on, banner, sound, name?, icon? }`: `on`, `banner` and `sound` are booleans; `name` a string of at
  most 64 characters; `icon` an `https:` URL of at most 512 characters.
- `dnd`: `{ until, schedule, zone }`: `until` a time (ms since 1970) or null; `schedule` null or
  `{ from, to, days? }` with `from` and `to` as `HH:MM` (24-hour) and `days` a list of weekdays (0 Sunday
  to 6 Saturday); `zone` an IANA time zone name.
- `updated`: a time (ms), raised by every write.

A reader MUST treat a record that breaks any of these as absent (§9.3's defaults), and of two valid
records MUST keep the one with the later `updated`.

9.3 **Defaults.** With no record, or an app missing from `apps`, the app is `{ on: true, banner: true,
sound: true }`, and do not disturb is off.

9.4 **Deciding** (`decideNotification(settings, appId, now)`) gives `{ show, banner, sound }`:
- the app is off: nothing (`show` false);
- `dnd.until` is later than `now`: nothing;
- `dnd.schedule` covers `now` in `dnd.zone`: nothing. A schedule covers the minutes from `from` up to
  (not including) `to`; when `to` is earlier than `from` it runs past midnight. With `days`, only a
  stretch that starts on one of those days counts. `from` equal to `to` covers nothing;
- otherwise it shows, with the app's `banner` and `sound`. With `banner` and `sound` both false it MUST
  NOT show anything (`show` false).

An app MUST decide this way before every notification it shows or asks a push for.

9.5 **An app adds itself.** An app that may notify MAY add its own entry, with the defaults of §9.3 and its
`name` and `icon`, when `apps` has none for its id. It MUST NOT change the switches of an entry that is
there.

9.6 **Changes arrive by themselves.** An app MUST watch the settings record and use a change as soon as it
arrives (no polling).

## 10. Passkeys

*Note:* a passkey gives a page a 32-byte secret that only that passkey produces, for a salt the page
chooses (WebAuthn's `prf` extension). Sealing the account's keys with that secret lets a person sign in
with the passkey alone: on a device where it is kept, or by scanning a QR code with the phone that keeps
it (the browser's own cross-device flow, over Bluetooth). No server checks anything: as with a password,
the sealed keys are public, and only the passkey opens them. A passkey belongs to one domain, its
relying party: the organization's domain (peer.ooo is the first), where the sign-in page is
(id.peer.ooo). Decided by the maintainer, Dec 24, 2026.

10.1 **Where.** An account's passkeys are the record at key `passkeys`, in the `public` space of the
account's own room `pigeonidp/account/<namespace>` (§4.2), owned by the account's `pub`. It MUST be
written only with the account's keys. The account record (§2) does not change.

10.2 **The record.**

```
{ v: 1, namespace, alias, pub, rp,
  copies: [ { id, salt, iv, data, created, label } ],
  updated, seq, sig }
```

| Field | What |
| --- | --- |
| `namespace`, `alias`, `pub` | the account's (§1, §2.1); `alias` as in its record |
| `rp` | the relying party ID the passkeys belong to, a domain name (for example `peer.ooo`) |
| `copies` | one entry per passkey, at most 32 |
| `copies[].id` | the passkey's credential ID, base64url without padding, at most 1,366 characters (1,023 bytes) |
| `copies[].salt` | the PRF salt for this passkey: 32 bytes, base64url without padding; SHOULD be the relying party's salt (§10.13) |
| `copies[].iv` | 12 random bytes, base64url without padding |
| `copies[].data` | the sealed keys (§10.4), base64url without padding |
| `copies[].created` | milliseconds since the epoch |
| `copies[].label` | a name for the passkey that its owner gave it ("Dan's iPhone"), at most 64 characters |
| `updated` | milliseconds since the epoch |
| `seq` | 1 for the first record, one more for each change (a safe integer) |
| `sig` | hybrid signature (UnSea §3.3) by the account's pair over the signed text (§10.3) |

The record, as JSON, MUST NOT exceed 64 KiB. Two copies MUST NOT have the same `id`.

10.3 **Signed text.** The signature covers exactly the JSON (as `JSON.stringify` writes it, no spaces)
of this array, in this order:

```
['pigeonidp-passkeys', v, namespace, aliasKey(alias), alias, pub, rp,
 [[id, salt, iv, data, created, label], ...],
 updated, seq]
```

with the copies in the record's order.

10.4 **Sealing.** For a passkey with credential ID `id` and PRF salt `salt`, the passkey's PRF output
for `salt` (32 bytes, WebAuthn `prf.results.first`) is the secret. The sealing key is HKDF-SHA256 of
the secret, with salt the UTF-8 of `pigeonidp-passkey-v1` and info the UTF-8 of
`<rp>|<namespace>|<aliasKey>|<pub>|<id>`, 32 bytes long, used as an AES-256-GCM key. The plaintext is
the UTF-8 JSON of the same object a version 2 account seals (§3.2): `{ pub, priv, epub, epriv, qpriv,
kpriv }`. `iv` is 12 random bytes, new for every sealing; `data` is the ciphertext with its 16-byte tag.
The secret and the sealing key MUST NOT leave the device.

10.5 **Checking a passkeys record.** A verifier MUST check all of the following, with the account's
current record (§4.4) in hand, and treat a passkeys record that fails any of them as absent:
- it is an object, at most 64 KiB as JSON;
- `v` is 1;
- `namespace` and the name key of `alias` are those of the account record, and `pub` is its `pub`;
- `rp` is a domain name: 1 to 253 characters of `a-z 0-9 . -`, no leading or trailing dot;
- `copies` is a list of at most 32 entries, each with `id`, `salt`, `iv` and `data` as base64url without
  padding of the lengths in §10.2, `created` a finite number, `label` a string of at most 64 characters,
  and no two with the same `id`;
- `seq` is a safe integer of at least 1, `updated` a finite number;
- `sig` is a hybrid signature that verifies with the account record's `{ pub, qpub }` (a classic-only
  signature MUST NOT pass). A passkeys record for a version 1 account MUST be refused.

10.6 **Which passkeys record is current.** Of two valid records, the one with the higher `seq`. A writer
MUST raise `seq` by one and set `updated` later than before.

10.7 **Opening.** Opening a copy with its passkey's secret MUST check that the keys inside match the
account record's `pub`, `qpub` and `kpub`, and MUST fail otherwise (as §3.4). A secret that doesn't
open the copy MUST fail, never return other keys.

10.8 **The user handle.** A passkey is made with WebAuthn `user.id` set to the 32 bytes of
SHA-256 of the UTF-8 of `pigeonidp-user-v1|<namespace>|<aliasKey>`, `user.name` set to the account's
name as written, and the `prf` extension asked for. So a sign-in that doesn't ask for a name first (the
person picks a passkey on their phone) learns, from the returned `userHandle`, a hash it can check but
not read. To turn it into a name, the room `pigeonidp/passkey-users` holds one write-once (`frozen`)
record per handle, at key `user/<hex of the handle>`, with value `{ v: 1, namespace, alias }`. Anyone
MAY write it; a reader MUST check that the handle computed from its `namespace` and `alias` is the key's
handle, and MUST treat it as absent otherwise. (Write-once and checkable, so the first writer can only
ever have written the right name.) A reader MUST NOT call a handle unknown (no such record) from a room with no linked
server: as §4.6, it MUST then wait for a link (up to `linkMs`), ask once more, and fail with `no-servers`
if none links. A reader MAY keep asking for a while (`waitMs`) before saying it is unknown.

10.9 **Signing in with a passkey.**
1. Find the account (§4.4) and its current passkeys record (§10.5, §10.6). With no name given: ask with
   an empty `allowCredentials`, read the name from the returned `userHandle` (§10.8), then find the
   account.
2. Ask the browser for the passkey with `rpId` the record's `rp` and the `prf` extension, giving each
   copy's salt for its own credential (`evalByCredential`).
3. Open the copy whose `id` is the returned credential's (§10.7). A credential the record doesn't list
   MUST fail.

10.10 **Adding and removing a passkey.** Only a device holding the account's keys (signed in) adds or
removes one: it makes the passkey (§10.8), gets its PRF secret for a new salt, seals the keys (§10.4),
and writes the next passkeys record with the copy added or taken out. An account has one set of keys and
as many passkeys as its owner adds (rev 9): a device-specific passkey per device, or one synced across
them, every copy kept beside the others (§10.12: a writer never replaces a newer record). A copy's `label`
SHOULD name the device it was added on ("Dan's MacBook Pro", "iPhone"). A device MAY pass the kept copies'
ids as `excludeCredentials` (`createPasskey({ exclude })`) when it wants no second passkey in a password
manager that already holds one. Removing a copy means a removed
passkey can't open newer records; whoever used it before already had the keys.

10.11 **The password stays.** An account record keeps its password copy (§3). A passkey is one more way
in, not a replacement; with no passkey, or a browser without PRF, the password signs in as before.

10.12 **Kept means on a storage server**, as §4.5. The passkeys record and the handle record MUST be
written only through rooms linked to a storage server, with PeerPigeon's `requireServers`, and a write
no linked server took MUST fail with `no-servers`. A writer MUST NOT replace a passkeys record with one
whose `seq` is not higher. The passkeys record MUST be read through a room linked to a storage
server: a reader MUST NOT take "no record" from a room with none linked (it waits for a link, as §4.6), and
a writer MUST read the record it replaces through the linked room it writes to (rev 8). Both MUST read it
as the storage servers have it now (PeerPigeon's `fetch`), not from a copy the device kept: a device showed
only its own passkey after another device added one (rev 9, Dec 25, 2026). Whenever an account's passkeys record is written, its handle record (§10.8)
MUST be written too unless it is already there. After writing it, the writer MUST read it back and fail if it is not
there, so a handle record that was not kept is never taken for one that was. A reader keeps only a passkeys record that passes
§10.5 against the account's current record (§4.4), and only a handle record that passes §10.8.

10.13 **One prompt without a name.** The relying party's salt is SHA-256 of the UTF-8 of
`pigeonidp-prf-v1|<rp>`. A passkey made for an account SHOULD use it as its copy's `salt`. A sign-in
without a name then asks once, with that salt for any passkey (`prf.eval`), and gets both the user
handle and the secret in one answer. The salt is not secret: each passkey's secret for it is its own.
A copy with another salt still opens by §10.9 (with its own salt, after the name is known).

