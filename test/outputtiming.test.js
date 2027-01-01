'use strict';
// Relays that go on later (API 1.2 "W<bank>"), as DeviceClass3 test/test_outputs: pause and delay of outputRules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { BankModel } = require('../src/dc3/BankModel');
const { Dc3Device } = require('../src/dc3/Dc3Device');

function make(settings, { keyed = false, busy = false } = {}) {
  const ptt = { keyed, busy, blocks() { return this.keyed; }, transmits() { return this.busy; } };
  const clock = { t: 1000 };
  const m = new BankModel({ banks: 1, ...settings }, ptt, () => clock.t);
  return { m, ptt, clock, status: () => m.statusJson().replace(',"LockStatus":false,"Interlock":false', '') };
}

test('delay: the relay waits, the rules already count it, it goes on after its time', () => {
  const { m, clock, status } = make({ banks: 2, lockToBank: 1, outputRules: [{ do: 'delay', bank: 0, pins: 0b10, ms: 500 }] });
  assert.ok(m.setValue(0b11, 0));
  assert.equal(status(), '{"B0":1,"B1":0,"W0":2}');
  assert.equal(m.setPin(1, 1, true), false, 'interlock: a waiting relay counts as on');
  clock.t += 499;
  assert.equal(m.poll(), false);
  clock.t += 1;
  assert.equal(m.poll(), true);
  m.statusJson(); // clears the interlock flag
  assert.equal(status(), '{"B0":3,"B1":0,"W0":0}');
});

test('delay: switched off while it waits, it never goes on', () => {
  const { m, clock, status } = make({ outputRules: [{ do: 'delay', bank: 0, pins: 1, ms: 100 }] });
  m.setPin(0, 0, true);
  m.setPin(0, 0, false);
  clock.t += 1000;
  assert.equal(m.poll(), false);
  assert.equal(status(), '{"B0":0,"W0":0}');
});

test('pause: first relay at once, a change waits after the old one went off', () => {
  const { m, clock, status } = make({ groups: [[0b11]], outputRules: [{ do: 'pause', bank: 0, pins: 0b11, ms: 30 }] });
  m.setPin(0, 0, true);
  assert.equal(status(), '{"B0":1,"W0":0}');
  m.setPin(1, 0, true);
  assert.equal(status(), '{"B0":0,"W0":2}');
  clock.t += 30;
  assert.ok(m.poll());
  assert.equal(status(), '{"B0":2,"W0":0}');
});

test('pause: a BCD code goes through 0, also for a relay both codes use', () => {
  const bcd = [[{ group: 0, title: '', codes: [[1, '', ''], [3, '', '']] }]];
  const { m, clock, status } = make({ bcd, outputRules: [{ do: 'pause', bank: 0, pins: 15, ms: 30 }] });
  m.setPin(32 + 1, 0, true);
  m.setPin(32 + 3, 0, true);
  assert.equal(status(), '{"B0":0,"W0":3}');
  clock.t += 30;
  m.poll();
  assert.equal(status(), '{"B0":3,"W0":0}');
});

test('PTT: pause switches at once or drops, delay waits for the end of the transmission', () => {
  for (const [onPtt, value] of [['switch', 2], ['drop', 0]]) {
    const { m, ptt, status } = make({ groups: [[0b11]], outputRules: [{ do: 'pause', bank: 0, pins: 0b11, ms: 30, onPtt }] });
    m.setPin(0, 0, true);
    m.setPin(1, 0, true);
    ptt.keyed = true;
    assert.ok(m.poll());
    assert.equal(status(), `{"B0":${value},"W0":0}`);
    assert.equal(m.values[0], value);
  }
  const { m, ptt, clock } = make({ outputRules: [{ do: 'delay', bank: 0, pins: 1, ms: 10 }] });
  m.setPin(0, 0, true);
  clock.t += 50;
  ptt.busy = true;
  assert.equal(m.poll(), false);
  ptt.busy = false;
  assert.equal(m.poll(), true);
});

test('a dropped relay takes the virtual button that needs it with it', () => {
  const { m, ptt, status } = make({
    virtual: [[{ label: ['', ''], pins: 0b110 }]], groups: [[0b11]],
    outputRules: [{ do: 'pause', bank: 0, pins: 0b11, ms: 30, onPtt: 'drop' }],
  });
  m.setPin(0, 0, true);
  m.setPin(16, 0, true);
  assert.equal(status(), '{"B0":4,"V0":1,"W0":2}');
  ptt.keyed = true;
  m.poll();
  assert.equal(status(), '{"B0":4,"V0":0,"W0":0}');
});

test('a running device pushes the relay when it goes on', async (t) => {
  const d = new Dc3Device({ name: 'D', port: 0, settings: { banks: 1, outputRules: [{ do: 'delay', bank: 0, pins: 1, ms: 800 }] } });
  await d.start();
  t.after(() => d.stop());
  const pushed = [];
  d.on('log', (e) => { if (e.dir === 'out') pushed.push(e.text); });
  const r = await (await fetch(`http://127.0.0.1:${d.port}/set0/0/1`)).text();
  assert.match(r, /"B0":0,"W0":1,/);
  assert.deepEqual([d.snapshot().values, d.snapshot().waiting], [[0], [1]]);
  for (let i = 0; i < 400 && !pushed.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.match(pushed[0], /"B0":1,"W0":0,/);
});

test('a drop: relays of the button that stay on are no longer held by it (BankModel::without)', () => {
  const { m, ptt, clock } = make({
    virtual: [[{ label: ['', ''], pins: 0b011 }]], groups: [[0b110]],
    outputRules: [{ do: 'pause', bank: 0, pins: 0b110, ms: 30, onPtt: 'drop' }],
  });
  m.setPin(2, 0, true);
  m.setPin(16, 0, true); // relay 1 waits for relay 2
  assert.deepEqual([m.waiting[0], m.held[0]], [0b010, 0b011]);
  ptt.keyed = true;
  clock.t += 1;
  m.poll();
  assert.deepEqual([m.values[0], m.active[0], m.held[0]], [0b001, 0, 0]);
});

test('restart: waiting relays are lost, rule overrides are off again, relays that are on stay', async (t) => {
  const d = new Dc3Device({ name: 'X', port: 0, settings: { banks: 1, outputRules: [{ do: 'delay', bank: 0, pins: 0b10, ms: 60000 }] } });
  await d.start();
  t.after(() => d.stop());
  d.setBank(0, 0b11);
  d.model.overrides[0] = true;
  assert.equal(d.model.waiting[0], 0b10);
  d.model.restarted();
  assert.deepEqual([d.model.values[0], d.model.waiting[0], d.model.overrides], [1, 0, [false, false, false]]);
});

test('setInput: only the numbers of input banks', () => {
  const d = new Dc3Device({ name: 'X', port: 0, settings: { banks: 1 }, inputs: { on: [0], radios: 0 } });
  assert.equal(d.setInput('length', 5), false);
  assert.equal(d.setInput(0, 5), true);
});
