'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { startStation, buildPacket, parsePacket } = require('../src');
const { FlexDiscovery } = require('../src/flex/FlexDiscovery');
const { testConfig, waitFor, flexClient } = require('./helpers');

let station, radio;
test.before(async () => {
  station = await startStation(testConfig(), { keepaliveMs: 200 });
  radio = station.flex(1);
});
test.after(() => station.stop());

const interlockLines = c => c.lines.filter(l => l.startsWith('S0|interlock'));

test('greeting V/H, info, sub slice all', async () => {
  const c = await flexClient(radio.port);
  await waitFor(() => c.lines.length >= 2);
  assert.match(c.lines[0], /^V\d+\.\d+\.\d+\.\d+$/);
  assert.match(c.lines[1], /^H[0-9A-F]{8}$/);
  assert.match(await c.cmd('info'), /^R1\|0\|model="FLEX-6600",chassis_serial="SIM-0001"/);
  assert.equal(await c.cmd('sub slice all'), 'R2|0|');
  const slices = await waitFor(() => { const s = c.lines.filter(l => /\|slice \d in_use=1/.test(l)); return s.length === 2 && s; });
  assert.match(slices[0], /slice 0 in_use=1 RF_frequency=14\.200000 mode=USB .*tx=1/);
  assert.match(slices[1], /slice 1 in_use=1 RF_frequency=7\.050000 mode=CW .*tx=0/);
  c.close();
});

test('slice tune, slice set and TX slice change publish status', async () => {
  const c = await flexClient(radio.port);
  await c.cmd('sub slice all');
  assert.equal(await c.cmd('slice tune 1 7.012'), 'R2|0|');
  await waitFor(() => c.lines.some(l => /slice 1 in_use=1 RF_frequency=7\.012000/.test(l)));
  await c.cmd('slice set 1 mode=LSB tx=1');
  await waitFor(() => c.lines.some(l => /slice 1 .*mode=LSB .*tx=1/.test(l)));
  assert.equal(radio.txSlice, 1);
  assert.equal(await c.cmd('slice tune 9 7.0'), 'R4|5000002C|');
  radio.setTxSlice(0);
  radio.updateSlice(1, { hz: 7050000, mode: 'CW' });
  c.close();
});

test('ANT interlock: create, not_ready blocks RF, ready lets it through, remove', async () => {
  const c = await flexClient(radio.port);
  await c.cmd('sub radio all');
  assert.equal(await c.cmd('interlock create type=ANT name=SSA2 serial=abc'), 'R2|0|1');
  assert.equal(await c.cmd('interlock not_ready 1'), 'R3|0|');
  radio.setPtt(true);
  await waitFor(() => interlockLines(c).some(l => l === 'S0|interlock state=PTT_REQUESTED reason=ANT:SSA2 tx_allowed=1'));
  await new Promise(r => setTimeout(r, 250));
  assert.equal(radio.state, 'PTT_REQUESTED');
  assert.equal(radio.rf, false, 'no RF while the interlock is not ready');
  await c.cmd('interlock ready 1');
  await waitFor(() => radio.rf);
  assert.ok(interlockLines(c).includes('S0|interlock state=TRANSMITTING tx_allowed=1'));
  radio.setPtt(false);
  await waitFor(() => radio.state === 'READY');
  assert.ok(interlockLines(c).includes('S0|interlock state=UNKEY_REQUESTED tx_allowed=1'));
  assert.equal(radio.interlocks.get(1).ready, true, 'ANT interlock is never reset by the radio');
  assert.equal(await c.cmd('interlock remove 1'), 'R5|0|');
  assert.equal(await c.cmd('interlock ready 1'), 'R6|5000008D|');
  assert.equal(await c.cmd('interlock ready'), 'R7|5000002C|');
  c.close();
});

test('AMP interlock starts not ready and falls back after a transmission', async () => {
  const c = await flexClient(radio.port);
  const id = (await c.cmd('interlock create type=AMP name=PA serial=1')).split('|')[2];
  assert.equal(radio.interlocks.get(Number(id)).ready, false);
  await c.cmd(`interlock ready ${id}`);
  await c.cmd('xmit 1');
  await waitFor(() => radio.rf);
  await c.cmd('xmit 0');
  await waitFor(() => radio.state === 'READY');
  assert.equal(radio.interlocks.get(Number(id)).ready, false);
  await c.cmd(`interlock remove ${id}`);
  c.close();
});

test('PTT without interlocks transmits; commands are recorded', async () => {
  radio.setPtt(true);
  await waitFor(() => radio.rf);
  radio.setPtt(false);
  await waitFor(() => radio.state === 'READY');
  assert.ok(radio.commands.includes('xmit 1'));
});

test('keepalive: disconnect without ping, ping keeps the connection', async () => {
  const c = await flexClient(radio.port);
  await c.cmd('keepalive enable');
  for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 100)); await c.cmd('ping'); }
  assert.equal(c.socket.destroyed, false);
  const closed = new Promise(r => c.socket.once('close', r));
  await closed;
});

test('discovery packet: VITA-49 header and payload round trip', () => {
  const pkt = buildPacket('model=FLEX-6600 serial=S1 ip=127.0.0.1 port=4992', 5);
  assert.equal(pkt.length % 4, 0);
  const header = pkt.readUInt32BE(0);
  assert.equal(header >>> 28, 3, 'ExtDataWithStreamId');
  assert.equal((header >>> 16) & 0xF, 5, 'packet count');
  assert.equal(header & 0xFFFF, pkt.length / 4, 'length in words');
  assert.equal(pkt.readUInt32BE(12), 0x534CFFFF);
  assert.deepEqual(parsePacket(pkt), { model: 'FLEX-6600', serial: 'S1', ip: '127.0.0.1', port: '4992' });
});

test('discovery broadcasts to the configured address', async () => {
  const rx = dgram.createSocket('udp4');
  await new Promise(r => rx.bind(0, '127.0.0.1', r));
  const got = new Promise(r => rx.once('message', m => r(m)));
  const d = new FlexDiscovery([radio], { address: '127.0.0.1', port: rx.address().port, intervalMs: 50 });
  d.start();
  const info = parsePacket(await got);
  d.stop(); rx.close();
  assert.equal(info.nickname, 'FLEX-SIM');
  assert.equal(info.port, String(radio.port));
});
