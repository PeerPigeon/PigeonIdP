# AGENTS.md: PigeonIdP

PigeonIdP is PeerPigeon's accounts: a name that is yours (claimed once, nobody else can take it),
your keys kept encrypted by your password on the storage servers, and the checks any app uses to
know a signature came from that account. Also a SAML identity provider for outside sign-in.

## The spec

[`spec/pigeonidp.md`](spec/pigeonidp.md), revision 6, with its test vectors in [`spec/vectors.json`](spec/vectors.json)
(checked by `test/vectors.test.js`). It builds on UnSea's spec (keys, hybrid signatures, password
encryption). Chapters: 0 post-quantum is required, 1 names, 2 account records (and the exact signed
text), 3 keys at rest, 4 where accounts are kept (claims, the account's room, which record is current),
5 checking a record, 6 proving who you are to an app (to settle), 7 SAML (to bring in), 8 test vectors,
9 notification settings (`notify.js`: one record per account, read by every app before it notifies), 10 passkeys (`passkeys.js`, to be built: the keys sealed once more per passkey with its PRF secret).

## Rules specific to PigeonIdP

- **A name claim is never overwritten or deleted.** Changes that could let a second claim win are
  security bugs.
- **No server ever sees a password or a private key** in the clear. Keys are encrypted on the device
  before they leave it.
- **Accounts live on the storage servers, never on relays.**
- Every check a verifier makes is in the spec and has a test with a forged record that must fail.
- Old record versions stay readable; `upgradeAccountRecord` moves them forward on the owner's next sign-in.

## Commands

- `npm test`: `node --test` on the records, accounts and vector tests, then `test/test.js` (which needs
  `peerpigeon` installed).
- `npm run vectors`: adds missing vectors to `spec/vectors.json`.
- `npm run test:no-webcrypto`: records without WebCrypto.

## Used by

Every app that signs people in (Loft, Chess, Meet, Jot, Console, Feed, addy.pw), PeerPigeon's demo,
and the mail bridge. A change to records or names needs to be checked against them.
## How work is done here: the spec comes first

The spec in `spec/` is the contract. The code implements it, and the tests prove it.

1. **Read the spec section** that covers what you are changing before touching code. If none
   covers it, the change starts with a new section.
2. **A change to behaviour that other implementations or other repos can see** (a wire format, a
   field, a signature input, a default that peers rely on, an error answer) changes the spec in the
   same pull request. Spec first, code second, in that order of commits.
3. **Normative words** follow RFC 2119: MUST, MUST NOT, SHOULD, SHOULD NOT, MAY. Use them only for
   what a conforming implementation is held to. Explanation goes in non-normative notes.
4. **Every MUST has a test** that names its section, e.g. `test('§6.2 a record without a signature is refused', …)`.
   A MUST with no test is a bug in the tests.
5. **Section numbers are stable.** Don't renumber; add new sections at the end of their chapter and
   mark withdrawn ones `Withdrawn in revision N`.
6. **Revisions are additive.** Each spec has a revision number and a changelog at its top. A change
   that an older peer would reject or misread is a breaking change: it needs a new major version of
   the format (its version field), a transition period where both are accepted, and a note in the
   changelog saying when the old one stops being accepted.
7. **When code and spec disagree,** don't silently pick one. Say which is wrong in the pull request
   and fix that one, with a test.
8. **Don't guess.** Check the spec, the code and the tests; run the code to see what it does. If
   something is still unclear, ask rather than assume.

## Rules that hold across every PeerPigeon repo

- **Relays introduce peers and nothing more.** A relay MUST NOT store application data, accounts,
  messages or files, and MUST NOT reveal a peer's private IP address. No TURN server.
- **No polling.** Changes are pushed when they happen (events, server push), never fetched on a timer
  to find out whether something changed.
- **Post-quantum is required, not optional.** New key pairs and accounts carry post-quantum keys
  (ML-DSA-65, ML-KEM-768); new signatures are hybrid and new sealed messages use the hybrid format.
  Classic-only (P-256 alone) formats are read, so old data keeps working, and never written for new data.
  See UnSea's spec, §0.
- **Storage servers hold ciphertext and hashes** wherever the data is private; they can't read it.
- **Signatures are checked by whoever receives the data**, never trusted because of where it came from.
- **Tests never reach public relays or storage servers.** Run a local relay and storage server on
  127.0.0.1 (see Testing). Never load-test or soak the public relays.
- **Commits** are authored by the maintainer (Daniel Raeder). Don't re-author commits, and don't set an
  AI as author or committer. Commit messages say what changed and why, in plain words.
- **`main` publishes to npm** (release.yml). Don't push to `main` without the maintainer's go-ahead;
  public repos follow the maintainer's push hours.

## Before you finish

- [ ] The spec section is updated (or a new one added), with its revision and changelog bumped if the
      behaviour others see changed.
- [ ] Every new or changed MUST has a test naming its section, and the whole suite passes.
- [ ] Nothing reached a public relay or storage server while testing.
- [ ] The README still matches (examples, options, defaults).
- [ ] Repos that depend on this one are named in the pull request, with what they need to change.
