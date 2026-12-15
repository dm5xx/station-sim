'use strict';
const net = require('node:net');
const WebSocket = require('ws');

/** Station config with every port 0 (free ports) and no control server unless asked. */
function testConfig(overrides = {}) {
  return {
    host: '127.0.0.1',
    dc3: [
      { name: 'A', kind: 'caesar', port: 0, settings: { banks: 2, titles: ['T0', 'T1'], labels: [[['L', 'x']]], groups: [[7], []], ptts: [{ gpio: 39, bank: 0 }] } },
      { name: 'P', kind: 'porcellus', port: 0, pttConnected: false, settings: { banks: 1, ptts: [{ gpio: 39, bank: 0 }] } },
      { name: 'N', kind: 'porcellus', port: 0, settings: { banks: 1 } },
    ],
    flex: { radios: [{ id: 1, port: 0, slices: [{ hz: 14200000, mode: 'USB' }, { hz: 7050000, mode: 'CW' }] }] },
    web: { port: 0, routes: {} },
    ...overrides,
  };
}

async function waitFor(fn, timeoutMs = 2000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

/** WebSocket client that collects text messages. */
async function wsClient(url, protocols) {
  const ws = new WebSocket(url, protocols);
  ws.messages = [];
  ws.on('message', d => ws.messages.push(d.toString()));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return ws;
}

/** Line-based TCP client for the Flex API; cmd(text) sends C<seq>|text and resolves with the R line. */
async function flexClient(port) {
  const socket = net.connect(port, '127.0.0.1');
  const c = { socket, lines: [], seq: 0 };
  let buf = '';
  socket.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { c.lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  c.cmd = async text => {
    const seq = ++c.seq;
    socket.write(`C${seq}|${text}\n`);
    return waitFor(() => c.lines.find(l => l.startsWith(`R${seq}|`)));
  };
  c.close = () => socket.destroy();
  return c;
}

module.exports = { testConfig, waitFor, wsClient, flexClient };
