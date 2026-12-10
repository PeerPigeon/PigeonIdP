// Makes spec/vectors.json: the test vectors of spec/pigeonidp.md. Vectors already in the file are kept
// (they must keep passing for ever); only missing ones are added. Run: node scripts/make-vectors.mjs
//
// Account records carry a hybrid signature and keys sealed with a random salt, so a record can't be
// made again byte for byte: the vectors are fixed records that must verify, open and compare as stated.
// What is deterministic (the signed text, the name key) is checked exactly.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { derivePair } from 'unsea';
import { createAccountRecord, signedText, updateAccountRecord } from '../records.js';
import { nameKey } from '../accounts.js';

const OUT = new URL('../spec/vectors.json', import.meta.url);
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const password = 'correct horse battery staple';
const v = { note: 'spec/pigeonidp.md, chapter 8. Made by scripts/make-vectors.mjs; checked by test/vectors.test.js. Never change or remove a vector: add new ones.' };

const pair = await derivePair(password, 'alice');
const legacyPair = await derivePair(password, { legacyUnsalted: true });
const now = 1765000000000;

v.account = old.account ?? {
  password,
  record: await createAccountRecord({ alias: 'Alice', namespace: 'pigeon-chess', keys: pair, password, now }),
};
v.account.signedText = signedText(v.account.record);
v.account.nameKey = nameKey('pigeon-chess', 'Alice');

v.update = old.update ?? {
  password: 'a new password, long enough',
  record: await updateAccountRecord(v.account.record, { keys: pair, password: 'a new password, long enough', now: now + 1000 }),
};

v.legacy = old.legacy ?? {
  password,
  record: await createAccountRecord({ alias: 'bob', namespace: 'pigeon-chess', keys: legacyPair, password, now, legacy: true }),
};
v.legacy.signedText = signedText(v.legacy.record);

writeFileSync(OUT, JSON.stringify(v, null, 2) + '\n');
console.log('wrote', OUT.pathname);
