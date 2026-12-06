import assert from 'node:assert/strict';
import test from 'node:test';
import { generateRandomPair } from 'unsea';

import {
  createAccountRecord,
  isPostQuantumRecord,
  openAccountRecord,
  updateAccountRecord,
  upgradeAccountRecord,
  verifyAccountRecord,
} from '../records.js';

const NS = 'pigeon-chess';

test('an account record verifies, opens with its password, and not with another', async () => {
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'Dan', namespace: NS, keys, password: 'Correct-Horse-9' });
  assert.equal(await verifyAccountRecord(record), true);
  assert.equal((await openAccountRecord(record, 'Correct-Horse-9')).pub, keys.pub);
  await assert.rejects(openAccountRecord(record, 'Wrong-Horse-9'));
});

test('a changed record no longer verifies', async () => {
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'dan', namespace: NS, keys, password: 'pw' });
  const other = await generateRandomPair();
  assert.equal(await verifyAccountRecord({ ...record, alias: 'mallory' }), false);
  assert.equal(await verifyAccountRecord({ ...record, seq: 9 }), false);
  assert.equal(await verifyAccountRecord({ ...record, pub: other.pub }), false, 'someone else\'s key cannot claim it');
});

test('new records are post-quantum: hybrid signed, Argon2id sealed', async () => {
  const keys = await generateRandomPair();
  const record = await createAccountRecord({ alias: 'Quinn', namespace: NS, keys, password: 'pw' });
  assert.equal(isPostQuantumRecord(record), true);
  assert.equal(record.keys.kdf, 'argon2id');
  assert.ok(record.sig.startsWith('pq1.'));
  assert.ok(JSON.stringify(record).length < 16 * 1024, `record is ${JSON.stringify(record).length} bytes`);
  assert.equal(await verifyAccountRecord(record), true);
  const opened = await openAccountRecord(record, 'pw');
  assert.equal(opened.qpub, keys.qpub);
  assert.equal(await verifyAccountRecord({ ...record, qpub: (await generateRandomPair()).qpub }), false, 'another qpub');
  const { qpub: _q, ...noQpub } = record;
  assert.equal(await verifyAccountRecord({ ...noQpub, v: 1 }), false, 'cannot pass as version 1');
});

test('a version 1 account upgrades in place: the same identity, post-quantum after', async () => {
  const old = await generateRandomPair({ postQuantum: false });
  const v1 = await createAccountRecord({ alias: 'Old', namespace: NS, keys: old, password: 'pw', legacy: true });
  assert.equal(v1.v, 1);
  assert.equal(await verifyAccountRecord(v1), true);
  const { keys, record: v2 } = await upgradeAccountRecord(v1, 'pw');
  assert.equal(keys.pub, old.pub, 'same identity');
  assert.equal(v2.v, 2);
  assert.equal(v2.seq, 2);
  assert.equal(isPostQuantumRecord(v2), true);
  const next = await updateAccountRecord(v2, { keys, password: 'pw-2' });
  assert.equal(await verifyAccountRecord(next), true);
  assert.equal((await openAccountRecord(next, 'pw-2')).qpub, keys.qpub);
});
