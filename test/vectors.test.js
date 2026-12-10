// spec/pigeonidp.md, chapter 8: the test vectors. Each must keep passing in every later version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aliasKey, compareAccountRecords, openAccountRecord, signedText, validAlias, verifyAccountRecord } from '../records.js';
import { nameKey } from '../accounts.js';

const v = JSON.parse(readFileSync(new URL('../spec/vectors.json', import.meta.url), 'utf8'));
const rec = v.account.record;

test('§1 a name is looked up trimmed and lower-case; 1–64 characters, no control characters', () => {
  assert.equal(aliasKey('  Alice '), 'alice');
  assert.equal(nameKey('pigeon-chess', 'Alice'), v.account.nameKey);
  assert.equal(validAlias(''), false);
  assert.equal(validAlias('a'.repeat(65)), false);
  assert.equal(validAlias('a\u0007b'), false);
});

test('§2.3 the signed text is exact', () => {
  assert.equal(signedText(rec), v.account.signedText);
  assert.equal(signedText(v.legacy.record), v.legacy.signedText);
});

test('§2.1 a new account record is version 2, with post-quantum keys and a hybrid signature', async () => {
  assert.equal(rec.v, 2);
  assert.ok(rec.qpub && rec.kpub && rec.sig.startsWith('pq1.'));
  assert.equal(await verifyAccountRecord(rec), true);
});

test('§5.1 a verifier refuses a record with any signed field changed, or its post-quantum half stripped', async () => {
  for (const changed of [
    { ...rec, alias: 'Alicia' },
    { ...rec, seq: rec.seq + 1 },
    { ...rec, kpub: v.update.record.kpub === rec.kpub ? rec.kpub.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) : v.update.record.kpub },
    { ...rec, keys: { ...rec.keys, m: rec.keys.m + 1 } },
    { ...rec, sig: rec.sig.slice(4).split('.')[0] },
    { ...rec, v: 1 },
  ]) assert.equal(await verifyAccountRecord(changed), false);
});

test('§3 the record opens with its password, to keys that match its public keys', async () => {
  const keys = await openAccountRecord(rec, v.account.password);
  assert.equal(keys.pub, rec.pub);
  assert.equal(keys.qpub, rec.qpub);
  await assert.rejects(openAccountRecord(rec, `${v.account.password}!`));
});

test('§4.3 a newer record from the same keys replaces the old; another key, a downgrade, or an old one does not', async () => {
  assert.equal(await verifyAccountRecord(v.update.record), true);
  assert.equal(compareAccountRecords(rec, v.update.record), 'accept');
  assert.equal(compareAccountRecords(v.update.record, rec), 'stale');
  assert.equal(compareAccountRecords(rec, { ...v.legacy.record, pub: rec.pub }), 'taken', 'no downgrade to version 1');
  assert.equal(compareAccountRecords(rec, v.legacy.record), 'taken', 'another key');
  assert.equal(compareAccountRecords(null, rec), 'accept');
});

test('§2.4 version 1 records (read only) still verify and open', async () => {
  const old = v.legacy.record;
  assert.equal(old.v, 1);
  assert.equal(await verifyAccountRecord(old), true);
  assert.equal((await openAccountRecord(old, v.legacy.password)).pub, old.pub);
});
