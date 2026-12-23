'use strict';
// Review 2026-12-23: the simulator also runs for weeks as SSA2's built-in simulator (child process). No request may
// end the process, and the lists kept for tests must not grow without end (a Flex client pings once a second).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startStation } = require('../src');
const { keep, MAX_KEPT } = require('../src/keep');
const { testConfig, flexClient } = require('./helpers');

/** Request with a raw target (fetch would normalise it). Resolves with the status, or 'closed'. */
function raw(port, target) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('closed'));
    req.end();
  });
}

/** WebSocket upgrade with a raw target; resolves with the first line of the answer ('' when just closed). */
function rawUpgrade(port, target) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    let text = '';
    s.on('data', (d) => { text += d.toString(); });
    s.on('error', () => {});
    s.on('close', () => resolve(text.split('\r\n')[0]));
    s.on('connect', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    setTimeout(() => s.destroy(), 1000);
  });
}

test('a request target that is no URL is refused; devices, test service and control server stay up', async (t) => {
  const station = await startStation(testConfig({ control: { port: 0 } }), { holdMs: 50 });
  t.after(() => station.stop());
  const A = station.dc3('A');
  for (const port of [A.port, station.web.port]) {
    assert.equal(await raw(port, '//'), 400);
    assert.equal(await raw(port, '/Get/'), port === A.port ? 200 : 404, 'still answering');
  }
  await rawUpgrade(A.port, '//');
  assert.equal(await raw(A.port, '/Get/'), 200, 'the device survived the bad upgrade request');
  assert.equal(await raw(station.control.port, '//'), 400, 'control server');
  assert.equal(await raw(station.control.port, '/'), 200, 'control server still answering');
});

test('a route of the test service that cannot be answered gives 500, the simulator stays up', async (t) => {
  const station = await startStation(testConfig(), { holdMs: 50 });
  t.after(() => station.stop());
  // The answer is built in a timer (delayMs): an exception there used to end the process.
  station.web.setRoute('/bad-status', { status: 99 });
  station.web.setRoute('/bad-header', { text: 'x', headers: { 'bad name': 'x' } });
  station.web.setRoute('/good', { text: 'fine' });
  assert.equal(await raw(station.web.port, '/bad-status'), 500);
  assert.equal(await raw(station.web.port, '/bad-header'), 500);
  assert.equal(await raw(station.web.port, '/good'), 200, 'still answering');
});

test('keep(): lists kept for tests are bounded, the newest entries stay', () => {
  const list = [];
  for (let i = 0; i < MAX_KEPT * 3; i += 1) keep(list, i);
  assert.ok(list.length <= MAX_KEPT, `length ${list.length}`);
  assert.equal(list.at(-1), MAX_KEPT * 3 - 1);
  assert.ok(list.length >= MAX_KEPT / 2, 'not emptied');
});

test('a Flex client that pings for a long time does not grow the command list', async (t) => {
  const station = await startStation(testConfig(), { holdMs: 50 });
  t.after(() => station.stop());
  const radio = station.flex(1);
  const c = await flexClient(radio.port);
  t.after(() => c.close());
  let batch = '';
  for (let i = 1; i <= MAX_KEPT + 500; i += 1) batch += `C${i}|ping\n`;
  c.socket.write(batch);
  c.seq = MAX_KEPT + 500;
  await c.cmd('ping');
  assert.ok(radio.commands.length <= MAX_KEPT, `commands ${radio.commands.length}`);
  assert.equal(radio.commands.at(-1), 'ping');
});
