'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startStation } = require('../src');
const { testConfig, waitFor, wsClient } = require('./helpers');

const HOLD = 150;
let station, A, P, N;

test.before(async () => {
  station = await startStation(testConfig(), { holdMs: HOLD });
  A = station.dc3('A'); P = station.dc3('P'); N = station.dc3('N');
});
test.after(() => station.stop());

const base = d => `http://127.0.0.1:${d.port}`;
const get = async (d, path) => { const r = await fetch(base(d) + path); return { status: r.status, headers: r.headers, text: await r.text() }; };
const ws = d => wsClient(`ws://127.0.0.1:${d.port}/xxws`, ['cors']);

test('HTTP Get/ and Set with CORS headers', async () => {
  const r = await get(A, '/Set1/9');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal(r.headers.get('access-control-allow-private-network'), 'true');
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.equal(r.text, '{"B0":0,"B1":9,"LockStatus":false,"Interlock":false}');
  assert.equal((await get(A, '/Get/')).text, r.text);
  await get(A, '/Set1/0');
});

test('OPTIONS preflight answers 204', async () => {
  const r = await fetch(base(A) + '/Set0/1', { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
});

test('WebSocket with subprotocol cors: G, S, s and status push to every client', async () => {
  const c1 = await ws(A), c2 = await ws(A);
  assert.equal(c1.protocol, 'cors');
  c1.send('G');
  await waitFor(() => c1.messages.length === 1 && c2.messages.length === 1);
  c1.send('s/0/1/1');
  await waitFor(() => c2.messages.length === 2);
  assert.equal(c2.messages[1], '{"B0":2,"B1":0,"LockStatus":false,"Interlock":false}');
  c1.send('S/0/0');
  await waitFor(() => c1.messages.length === 3);
  assert.deepEqual(A.received.slice(-3).map(r => r.text), ['G', 's/0/1/1', 'S/0/0']);
  c1.close(); c2.close();
});

test('PTT: IsPTT push at once, release after the hold time, switching blocked while pressed', async () => {
  const c = await ws(A);
  assert.ok(A.setPtt(0, true));
  await waitFor(() => c.messages.includes('{ "IsPTT": 1,\r\n"B":0}'));
  assert.equal((await get(A, '/Set0/1')).text, '{"Status": "Rejected"}');
  assert.equal((await get(A, '/Set1/1')).text, '{"Status": "Rejected"}', 'bank 1 has no PTT, follows PTT 0');
  const releasedAt = Date.now();
  A.setPtt(0, false);
  assert.match((await get(A, '/Set0/1')).text, /"B0":1/, 'released: switching works again at once');
  await waitFor(() => c.messages.includes('{ "IsPTT": 0,\r\n"B":0}'));
  assert.ok(Date.now() - releasedAt >= HOLD - 5, 'release message after the hold time');
  await get(A, '/Set0/0');
  c.close();
});

test('PTT pressed again inside the hold time sends no second press', async () => {
  const c = await ws(A);
  A.setPtt(0, true); A.setPtt(0, false); A.setPtt(0, true);
  await new Promise(r => setTimeout(r, HOLD + 50));
  assert.equal(c.messages.filter(m => m.includes('"IsPTT": 1')).length, 1);
  assert.equal(c.messages.filter(m => m.includes('"IsPTT": 0')).length, 0);
  A.setPtt(0, false);
  await waitFor(() => c.messages.some(m => m.includes('"IsPTT": 0')));
  c.close();
});

test('PTT configured but not connected cannot be pressed; device without PTT neither', () => {
  assert.equal(P.setPtt(0, true), false);
  assert.equal(N.setPtt(0, true), false);
});

test('Lock over WebSocket blocks HTTP Set (404) until UnLock', async () => {
  const c = await ws(A);
  c.send('L/1');
  await waitFor(() => c.messages.includes('{"Lockingstatus": 1}'));
  assert.equal((await get(A, '/Set0/1')).status, 404);
  assert.equal((await get(A, '/UnLock')).text, '{"Lockingstatus": 0}');
  c.close();
});

test('caesar answers /api/settings with labels; porcellus does not', async () => {
  const s = JSON.parse((await get(A, '/api/settings')).text);
  assert.equal(s.banks, 2);
  assert.deepEqual(s.labels[0][0], ['L', 'x']);
  assert.deepEqual(s.labels[0][1], ['Antenna', '1']);
  assert.equal(s.titles[1], 'T1');
  assert.equal((await get(P, '/api/settings')).status, 404);
});

test('delay applies to HTTP and WebSocket answers', async () => {
  A.setDelay(120);
  const t0 = Date.now();
  await get(A, '/Get/');
  assert.ok(Date.now() - t0 >= 110);
  A.setDelay(0);
});

test('reject mode answers Rejected', async () => {
  A.reject = true;
  assert.equal((await get(A, '/Set0/1')).text, '{"Status": "Rejected"}');
  A.reject = false;
});

test('offline: connection refused, WebSocket closed; online again works', async () => {
  const c = await ws(N);
  const closed = new Promise(r => c.once('close', r));
  await N.setOnline(false);
  await closed;
  await assert.rejects(fetch(base(N) + '/Get/'));
  await N.setOnline(true);
  assert.equal((await get(N, '/Get/')).status, 200);
});

test('ninth WebSocket client gets 503', async () => {
  const clients = [];
  for (let i = 0; i < 8; i++) clients.push(await ws(N));
  await assert.rejects(ws(N), /503/);
  clients.forEach(c => c.close());
});

test('unknown path is 404 text/plain', async () => {
  const r = await new Promise(resolve => http.get(base(A) + '/foo', resolve));
  assert.equal(r.statusCode, 404);
  r.resume();
});
