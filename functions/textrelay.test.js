// Run with: node --test   (from the functions folder)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mainPhoneAlert } = require('./textrelay');

const main = { dev: 'd1', uid: 'u1', token: 'tok' };
const entry = { status: 'waiting', phone: 'd1', driver: 'Mike', ref_no: 1201, to: '2045550111', body: 'x' };

test('a waiting text alerts the main phone', () => {
  assert.deepStrictEqual(mainPhoneAlert(entry, main, true), { title: 'Tap to send', body: 'The computer is sending #1201 to Mike from this phone. Tap to send it.' });
});
test('a new dispatch with no number yet still alerts', () => {
  assert.strictEqual(mainPhoneAlert({ ...entry, ref_no: null }, main, true).body, 'The computer is sending a text to Mike from this phone. Tap to send it.');
});
test('no alert once the phone took it, or it was sent or cancelled', () => {
  for (const status of ['sending', 'sent', 'failed', 'cancelled', 'unsure']) assert.strictEqual(mainPhoneAlert({ ...entry, status }, main, true), null);
});
test('no alert with no main phone, no token, or a main phone that is not staff', () => {
  assert.strictEqual(mainPhoneAlert(entry, null, true), null);
  assert.strictEqual(mainPhoneAlert(entry, { ...main, token: null }, true), null);
  assert.strictEqual(mainPhoneAlert(entry, main, false), null);
});
test('a main phone picked after the text was made still gets it (it sends any waiting text)', () => {
  assert.ok(mainPhoneAlert(entry, { ...main, dev: 'd2' }, true));
});

const { takeForPush, resultUpdate } = require('./textrelay');

test('a waiting text is taken for the push, once', () => {
  const t = takeForPush(entry, main, 'k1', 5);
  assert.strictEqual(t.status, 'sending');
  assert.strictEqual(t.via, 'push');
  assert.strictEqual(t.key, 'k1');
  assert.strictEqual(t.phone, 'd1');
  assert.strictEqual(takeForPush(t, main, 'k2', 6), undefined, 'already taken: left alone');
  assert.strictEqual(takeForPush({ ...entry, status: 'cancelled' }, main, 'k', 6), undefined);
  assert.strictEqual(takeForPush(null, main, 'k', 6), null);
});
test('only the matching report marks the text', () => {
  const t = takeForPush(entry, main, 'k1', 5);
  assert.deepStrictEqual(resultUpdate(t, { key: 'k1', status: 'sent' }, 9), { status: 'sent', err: null, done_at: 9 });
  assert.deepStrictEqual(resultUpdate(t, { key: 'k1', status: 'failed', err: 'No service' }, 9), { status: 'failed', err: 'No service', done_at: 9 });
  assert.strictEqual(resultUpdate(t, { key: 'nope', status: 'sent' }, 9), null, 'wrong key');
  assert.strictEqual(resultUpdate(t, { key: 'k1', status: 'waiting' }, 9), null, 'not a result');
  assert.strictEqual(resultUpdate({ ...t, status: 'sent' }, { key: 'k1', status: 'failed' }, 9), null, 'already reported');
  assert.strictEqual(resultUpdate({ ...entry, status: 'sending', key: 'k1' }, { key: 'k1', status: 'sent' }, 9), null, 'taken by the open app, not the push');
});
