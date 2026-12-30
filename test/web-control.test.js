'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startStation } = require('../src');
const { testConfig, waitFor, wsClient } = require('./helpers');

let station, web;
test.before(async () => {
  station = await startStation(testConfig({ control: { port: 0 } }));
  web = station.web;
});
test.after(() => station.stop());

test('test service: JSON, text, status, 404', async () => {
  web.setRoute('/j', { status: 200, json: { temp: 42 } });
  web.setRoute('/t', { status: 503, text: 'busy' });
  const j = await fetch(web.url + '/j');
  assert.equal(j.headers.get('content-type'), 'application/json');
  assert.deepEqual(await j.json(), { temp: 42 });
  const t = await fetch(web.url + '/t');
  assert.equal(t.status, 503);
  assert.equal(await t.text(), 'busy');
  assert.equal((await fetch(web.url + '/none')).status, 404);
});

test('test service: delay, unreachable, POST recorded with body and headers', async () => {
  web.setRoute('/slow', { json: {}, delayMs: 120 });
  web.setRoute('/down', { unreachable: true });
  const t0 = Date.now();
  await fetch(web.url + '/slow');
  assert.ok(Date.now() - t0 >= 110);
  await assert.rejects(fetch(web.url + '/down'));
  web.setRoute('/p', { json: { ok: true } });
  await fetch(web.url + '/p?x=1', { method: 'POST', body: '{"a":1}', headers: { 'X-Key': 'k' } });
  const call = web.callsTo('/p')[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.body, '{"a":1}');
  assert.equal(call.query, '?x=1');
  assert.equal(call.headers['x-key'], 'k');
});

test('control API: state, DC3 PTT and bank, live WebSocket pushes', async () => {
  const url = station.control.url;
  const state = await (await fetch(url + '/api/state')).json();
  assert.deepEqual(state.dc3.map(d => d.name), ['A', 'P', 'N']);
  const live = await wsClient(url.replace('http', 'ws') + '/live');
  await waitFor(() => live.messages.length >= 1);
  assert.equal(JSON.parse(live.messages[0]).type, 'state');
  const post = (path, body) => fetch(url + path, { method: 'POST', body: JSON.stringify(body) });
  const r = await post('/api/dc3/A', { bank: { bank: 1, value: 3 } });
  assert.deepEqual((await r.json()).values, [0, 3]);
  assert.deepEqual((await (await post('/api/dc3/A', { key: { bank: 0, key: 4, on: true } })).json()).values, [16, 3]);
  await waitFor(() => live.messages.some(m => { const x = JSON.parse(m); return x.type === 'dc3' && x.data.values[1] === 3; }));
  assert.equal((await post('/api/dc3/P', { ptt: { index: 0, pressed: true } })).status, 409);
  assert.equal((await post('/api/dc3/X', {})).status, 404);
  const f = await (await post('/api/flex/1', { slice: { index: 0, hz: 3573000, mode: 'DIGU' } })).json();
  assert.equal(f.slices[0].hz, 3573000);
  assert.equal((await post('/api/web', { route: { path: '/new', spec: { text: 'hi' } } })).status, 200);
  assert.equal(await (await fetch(web.url + '/new')).text(), 'hi');
  live.close();
});

test('control page is served', async () => {
  const r = await fetch(station.control.url + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /station-sim/);
});
