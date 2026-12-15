#!/usr/bin/env node
'use strict';
// npm run sim [-- --config <file>]
// Child-process mode (started with an IPC channel, e.g. child_process.fork from SSA²): after the start the process
// sends {type:'ready', devices:[{name, port}], radios:[{id, port}], control:<url>|null}, or {type:'error', message}
// and exits with 1. It stops and exits when the parent disconnects (works on Windows, unlike signals).
const { startStation, loadConfig, DEFAULT_CONFIG } = require('./Station');

const args = process.argv.slice(2);
const i = args.indexOf('--config');
const file = i >= 0 ? args[i + 1] : DEFAULT_CONFIG;
const ipc = typeof process.send === 'function';

function readyMessage(station) {
  return {
    type: 'ready',
    devices: station.devices.map(d => ({ name: d.name, port: d.port })),
    radios: station.radios.map(r => ({ id: r.id, port: r.port })),
    control: station.control ? station.control.url : null,
  };
}

let station = null;
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  Promise.resolve(station && station.stop()).catch(() => {}).finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
if (ipc) process.on('disconnect', stop);

Promise.resolve()
  .then(() => startStation(loadConfig(file)))
  .then(s => {
    station = s;
    if (stopping) return s.stop();
    if (ipc) return process.send(readyMessage(s));
    const host = s.config.host || '127.0.0.1';
    console.log(`station-sim (${file})`);
    for (const d of s.devices) console.log(`  DC3  ${d.name.padEnd(10)} http://${host}:${d.port}  ws://${host}:${d.port}/xxws`);
    for (const r of s.radios) console.log(`  Flex ${String(r.id).padEnd(10)} tcp ${host}:${r.port}`);
    if (s.web) console.log(`  Web  test service  ${s.web.url}`);
    if (s.control) console.log(`  Sim page           ${s.control.url}`);
  })
  .catch(err => {
    if (ipc && process.connected) process.send({ type: 'error', message: err.message }, () => process.exit(1));
    else { console.error(err.message); process.exit(1); }
  });
