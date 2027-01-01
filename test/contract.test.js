'use strict';
// Plays the DeviceClass3 API contract (copy in test/contract, tools/sync-dc3-contract.js) against the simulated
// device: in process for exact WebSocket replies, over real HTTP for the HTTP sequence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Dc3Device } = require('../src/dc3/Dc3Device');
const { API_VERSION } = require('../src/dc3/Dc3Protocol');

const dir = path.join(__dirname, 'contract');
const bytes = fs.readFileSync(path.join(dir, 'dc3-api.json'));
const contract = JSON.parse(bytes.toString('utf8'));
const source = JSON.parse(fs.readFileSync(path.join(dir, 'dc3-api.source.json'), 'utf8'));

const device = (extra = {}) => new Dc3Device({ name: 'C', kind: 'caesar', port: 0, settings: { banks: contract.device.banks }, ...extra });

function checkHttp(step, reply) {
  assert.equal(reply.status, step.status, step.path);
  if (step.body !== undefined) assert.equal(reply.body, step.body, step.path);
  for (const part of step.contains || []) assert.ok(reply.body.includes(part), `${step.path}: ${part} in ${reply.body}`);
}

test('the contract copy is unchanged and matches the simulator version', () => {
  const lf = bytes.toString('utf8').replace(/\r\n/g, '\n');  // as tools/sync-dc3-contract.js: line ends do not count
  assert.equal(crypto.createHash('sha256').update(lf).digest('hex'), source.sha256, 'copy edited: run tools/sync-dc3-contract.js');
  assert.equal(contract.apiVersion, API_VERSION);
  assert.ok(contract.http.length > 10 && contract.ws.length > 10);
});

test('HTTP sequence over the network', async (t) => {
  const d = device();
  d.protocol.restart = () => {};  // /Reset: no simulated restart after the test stopped the device
  await d.start();
  t.after(() => d.stop());
  for (const step of contract.http) {
    const r = await fetch(`http://127.0.0.1:${d.port}${step.path}`);
    checkHttp(step, { status: r.status, body: await r.text() });
  }
});

test('WebSocket sequence: exact replies to the clients', () => {
  const d = device();
  const sent = [];
  d.protocol.broadcast = (text) => sent.push(text);
  d.protocol.restart = () => {};
  for (const step of contract.ws) {
    const before = sent.length;
    d.protocol.handleWs(step.send);
    assert.deepEqual(sent.slice(before), step.replies, step.send);
  }
});

test('keys (API 1.1): BCD codes and virtual buttons over HTTP and WebSocket', () => {
  const bcd = [], virtual = [];
  for (const g of contract.keys.device.bcd) (bcd[g.bank] ||= []).push({ group: g.group, title: '', codes: g.codes.map(c => [c, '', '']) });
  for (const x of contract.keys.device.virtual) (virtual[x.bank] ||= [])[x.button] = { label: ['', ''], pins: x.pins };
  const settings = { banks: contract.device.banks, bcd, virtual };
  const h = device({ settings });
  for (const step of contract.keys.http) checkHttp(step, h.protocol.handleHttp(step.path));
  const w = device({ settings });
  const sent = [];
  w.protocol.broadcast = (text) => sent.push(text);
  for (const step of contract.keys.ws) {
    const before = sent.length;
    w.protocol.handleWs(step.send);
    assert.deepEqual(sent.slice(before), step.replies, step.send);
  }
});

test('inputs (API 1.2): I and Auto in the status, band data automatic over HTTP and WebSocket', () => {
  const { on, radios } = contract.inputs.device;
  const h = device({ inputs: { on, radios } });
  for (const step of contract.inputs.http) checkHttp(step, h.protocol.handleHttp(step.path));
  const w = device({ inputs: { on, radios } });
  const sent = [];
  w.protocol.broadcast = (text) => sent.push(text);
  for (const step of contract.inputs.ws) {
    const before = sent.length;
    w.protocol.handleWs(step.send);
    assert.deepEqual(sent.slice(before), step.replies, step.send);
  }
  assert.equal(h.setInput(1, 7), true);
  assert.match(h.model.statusJson(), /"I0":5,"I1":7,"Auto":3/);
  for (const [bank, mask] of [[2, 1], [0, 65536], [0, '1']]) assert.equal(h.setInput(bank, mask), false);
  assert.equal(device().protocol.handleHttp('/Auto1/1').status, 404, 'firmware without inputs');
  assert.equal(device({ inputs: { on: [0] } }).protocol.handleHttp('/Auto1/1').body, '{"Status": "Rejected"}', 'no band data');
  assert.throws(() => device({ inputs: { on: 5 } }), /inputs must be/);
});

test('firmware before API 1.0 (porcellus): no ApiVersion, /ESPStatus unlocks (v1)', () => {
  const d = device({ kind: 'porcellus' });
  assert.equal(d.apiVersion, null);
  d.protocol.handleHttp('/Lock');
  const r = d.protocol.handleHttp('/ESPStatus');
  assert.equal(r.body, '{"Dev":"Impero","BaseIPPort":"127.0.0.1:0"}');
  assert.equal(d.model.deviceLocked, false);
  d.apiVersion = '2.1';
  assert.match(d.protocol.handleHttp('/ESPStatus').body, /"ApiVersion":"2.1"/);
  assert.equal(d.snapshot().apiVersion, '2.1');
});
