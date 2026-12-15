#!/usr/bin/env node
'use strict';
// npm run sim [-- --config <file>]
const { startStation, loadConfig, DEFAULT_CONFIG } = require('./Station');

const args = process.argv.slice(2);
const i = args.indexOf('--config');
const file = i >= 0 ? args[i + 1] : DEFAULT_CONFIG;

startStation(loadConfig(file)).then(station => {
  const host = station.config.host || '127.0.0.1';
  console.log(`station-sim (${file})`);
  for (const d of station.devices) console.log(`  DC3  ${d.name.padEnd(10)} http://${host}:${d.port}  ws://${host}:${d.port}/xxws`);
  for (const r of station.radios) console.log(`  Flex ${String(r.id).padEnd(10)} tcp ${host}:${r.port}`);
  if (station.web) console.log(`  Web  test service  ${station.web.url}`);
  if (station.control) console.log(`  Sim page           ${station.control.url}`);
  const stop = () => station.stop().finally(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}).catch(err => { console.error(err.message); process.exit(1); });
