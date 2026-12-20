'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BankModel } = require('../src/dc3/BankModel');
const { Dc3Protocol, number } = require('../src/dc3/Dc3Protocol');

const free = { blocks: () => false };

test('setPin in a group switches the other group pins off', () => {
  const m = new BankModel({ banks: 1, groups: [[0b111]] }, free);
  assert.ok(m.setPin(0, 0, true));
  assert.ok(m.setPin(2, 0, true));
  assert.equal(m.values[0], 0b100);
});

test('setValue that breaks a group is rejected and switches nothing (atomic)', () => {
  const m = new BankModel({ banks: 1, groups: [[0b111]] }, free);
  m.setValue(0b1000, 0);
  assert.equal(m.setValue(0b1011, 0), false);
  assert.equal(m.values[0], 0b1000);
});

test('disabled pins never switch on', () => {
  const m = new BankModel({ banks: 1, disabled: [0b10] }, free);
  assert.equal(m.setPin(1, 0, true), false);
  assert.equal(m.setValue(0b10, 0), false);
});

test('lockToBank interlock rejects and reports Interlock once', () => {
  const m = new BankModel({ banks: 2, lockToBank: 1 }, free);
  assert.ok(m.setPin(3, 0, true));
  assert.equal(m.setPin(3, 1, true), false);
  assert.match(m.statusJson(), /"Interlock":true/);
  assert.match(m.statusJson(), /"Interlock":false/);
});

test('slot lock and inner-bank lock', () => {
  const m = new BankModel({ banks: 2, slotLocks: [[0, 0b10]], innerBankLock: true, innerLocks: [[1, 4, 5]] }, free);
  assert.ok(m.setPin(1, 1, true));
  assert.equal(m.setPin(1, 0, true), false, 'slot lock: pin 1 of bank 0 locked by bank 1');
  assert.ok(m.setPin(4, 1, true));
  assert.equal(m.setPin(5, 1, true), false, 'inner lock 4/5');
  m.overrides[1] = true;
  assert.ok(m.setPin(5, 1, true), 'override InnerBankLock');
});

test('slot lock works both ways (stored on one bank only)', () => {
  const m = new BankModel({ banks: 2, slotLocks: [[0, 0b10]] }, free);
  assert.ok(m.setPin(1, 0, true));
  assert.equal(m.setPin(1, 1, true), false, 'bank 1 pin 1 locked by bank 0 pin 1');
  assert.equal(m.setValue(0b10, 1), false);
  assert.equal(m.values[1], 0);
});

test('setValue with both pins of an inner-bank lock is rejected', () => {
  const m = new BankModel({ banks: 1, innerBankLock: true, innerLocks: [[0, 0, 1]] }, free);
  assert.equal(m.setValue(0b11, 0), false);
  assert.equal(m.values[0], 0);
  assert.ok(m.setValue(0b01, 0));
  assert.ok(m.setValue(0b10, 0), 'pin 0 off and pin 1 on in one value');
});

test('transmit guard blocks switching', () => {
  const m = new BankModel({ banks: 1 }, { blocks: () => true });
  assert.equal(m.setPin(0, 0, true), false);
  assert.equal(m.setValue(1, 0), false);
});

test('status text as the firmware', () => {
  const m = new BankModel({ banks: 2 }, free);
  m.setValue(5, 1);
  assert.equal(m.statusJson(), '{"B0":0,"B1":5,"LockStatus":false,"Interlock":false}');
});

test('numbers are strict (StringView::toUnsigned)', () => {
  assert.equal(number('12', 255), 12);
  for (const bad of ['', 'abc', '-1', '1.5', '70000', '12345678901']) assert.equal(number(bad, 0xFFFF), null, bad);
});

test('HTTP commands, lock and overrides', () => {
  const m = new BankModel({ banks: 2 }, free);
  const sent = [];
  const p = new Dc3Protocol(m, { active: () => false }, { broadcast: t => sent.push(t), restart: () => {}, clientCount: () => 0 });
  assert.equal(p.handleHttp('/Set1/7').body, '{"B0":0,"B1":7,"LockStatus":false,"Interlock":false}');
  assert.equal(p.handleHttp('/set0/15/1').body, '{"B0":32768,"B1":7,"LockStatus":false,"Interlock":false}');
  assert.equal(p.handleHttp('/Set9/1').body, '{"Status": "Rejected"}');
  assert.equal(p.handleHttp('/set0/16/1').body, '{"Status": "Rejected"}');
  assert.equal(p.handleHttp('/Lock').body, '{"Lockingstatus": 1}');
  assert.equal(p.handleHttp('/Set0/1').status, 404, 'locked: /Set falls through to 404');
  assert.equal(p.handleHttp('/UnLock').body, '{"Lockingstatus": 0}');
  assert.equal(p.handleHttp('/LIG/1/1').body, '{"Status": "OK"}');
  assert.equal(m.overrides[1], true);
  assert.equal(p.handleHttp('/LIG/3/1').body, '{"Status": "Rejected"}');
  assert.equal(p.handleHttp('/nothing').status, 404);
});

test('WebSocket commands answer with broadcasts', () => {
  const m = new BankModel({ banks: 1 }, free);
  const sent = [];
  const p = new Dc3Protocol(m, { active: i => i === 0 }, { broadcast: t => sent.push(t), restart: () => {}, clientCount: () => 2 });
  p.handleWs('S/0/3');
  p.handleWs('s/0/4/1');
  p.handleWs('S/0');            // missing value: no answer
  p.handleWs('S/0/abc');        // invalid: status, nothing switched
  p.handleWs('X/0/1/1');        // radio 1 transmitting: not switched
  p.handleWs('X/0/2/2');        // radio 2 free
  p.handleWs('L/1');
  p.handleWs('L/x');            // ignored
  p.handleWs('C');
  assert.deepEqual(sent, [
    '{"B0":3,"LockStatus":false,"Interlock":false}',
    '{"B0":19,"LockStatus":false,"Interlock":false}',
    '{"B0":19,"LockStatus":false,"Interlock":false}',
    '{"B0":19,"LockStatus":false,"Interlock":false}',
    '{"B0":2,"LockStatus":false,"Interlock":false}',
    '{"Lockingstatus": 1}',
    '{ "Count": 2,\n "Free":180000}',
  ]);
});

test('reject mode refuses switching', () => {
  const m = new BankModel({ banks: 1 }, free);
  const p = new Dc3Protocol(m, { active: () => false }, { broadcast: () => {}, restart: () => {}, clientCount: () => 0 });
  p.reject = true;
  assert.equal(p.handleHttp('/Set0/1').body, '{"Status": "Rejected"}');
  p.handleWs('S/0/1');
  assert.equal(m.values[0], 0);
});
