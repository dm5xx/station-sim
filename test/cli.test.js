'use strict';
// Child-process mode of src/cli.js (used by SSA²): ready message with the real ports, error message, exit on disconnect.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { fork } = require('node:child_process');
const { testConfig } = require('./helpers');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');

function writeConfig(cfg) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simcli-'));
  const file = path.join(dir, 'sim.json');
  fs.writeFileSync(file, JSON.stringify(cfg));
  return file;
}

function start(file) {
  const child = fork(CLI, ['--config', file], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const first = new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('exit', code => reject(new Error(`exited ${code} before a message`)));
  });
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  return { child, first, exited };
}

test('ready message lists the real ports; disconnect stops the process', async () => {
  const { child, first, exited } = start(writeConfig(testConfig({ control: { port: 0 } })));
  const msg = await first;
  assert.equal(msg.type, 'ready');
  assert.deepEqual(msg.devices.map(d => d.name), ['A', 'P', 'N']);
  assert.ok(msg.devices.every(d => d.port > 0));
  assert.equal(msg.radios[0].id, 1);
  assert.match(msg.control, /^http:\/\/127\.0\.0\.1:\d+$/);
  const res = await fetch(`http://127.0.0.1:${msg.devices[0].port}/Get/`);
  assert.equal(res.status, 200);
  child.disconnect();
  assert.equal(await exited, 0);
});

test('a port in use gives an error message and exit code 1', async () => {
  const blocker = net.createServer();
  await new Promise(r => blocker.listen(0, '127.0.0.1', r));
  const port = blocker.address().port;
  try {
    const cfg = testConfig();
    cfg.dc3[0].port = port;
    const { first, exited } = start(writeConfig(cfg));
    const msg = await first;
    assert.equal(msg.type, 'error');
    assert.match(msg.message, /EADDRINUSE/);
    assert.equal(await exited, 1);
  } finally {
    blocker.close();
  }
});
