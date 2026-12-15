'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Dc3Device } = require('./dc3/Dc3Device');
const { FlexRadio } = require('./flex/FlexRadio');
const { FlexDiscovery } = require('./flex/FlexDiscovery');
const { TestService } = require('./web/TestService');
const { ControlServer } = require('./control/ControlServer');

const DEFAULT_CONFIG = path.join(__dirname, '..', 'sim.config.json');

function loadConfig(file = DEFAULT_CONFIG) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Checks the parts of a config that would otherwise fail late or silently. Throws with a readable message. */
function validateConfig(cfg) {
  const names = new Set();
  for (const d of cfg.dc3 || []) {
    if (!d.name) throw new Error('dc3: every device needs a name');
    if (names.has(d.name)) throw new Error(`dc3: duplicate name ${d.name}`);
    names.add(d.name);
    if (!Number.isInteger(d.port)) throw new Error(`dc3 ${d.name}: port must be an integer (0 = any free port)`);
    const banks = (d.settings || {}).banks;
    if (!Number.isInteger(banks) || banks < 1 || banks > 16) throw new Error(`dc3 ${d.name}: settings.banks must be 1-16`);
    for (const p of d.settings.ptts || []) if (!(p.bank >= 0 && p.bank < banks)) throw new Error(`dc3 ${d.name}: ptt bank out of range`);
  }
  for (const r of (cfg.flex || {}).radios || []) {
    if (!Number.isInteger(r.id) || !Number.isInteger(r.port)) throw new Error('flex: every radio needs an integer id and port');
  }
  return cfg;
}

/**
 * The whole simulated station in one process: DC3 devices, Flex radios (+ optional discovery), the test web
 * service and the control page/API. Use from tests: `const s = await startStation(cfg); ... await s.stop();`
 */
class Station {
  constructor(cfg, { holdMs, keepaliveMs, control = true } = {}) {
    validateConfig(cfg);
    const host = cfg.host || '127.0.0.1';
    this.config = cfg;
    this.devices = (cfg.dc3 || []).map(d => new Dc3Device(d, { host, holdMs }));
    this.radios = ((cfg.flex || {}).radios || []).map(r => new FlexRadio(r, { host, keepaliveMs }));
    this.web = cfg.web ? new TestService(cfg.web, { host }) : null;
    const disc = (cfg.flex || {}).discovery || {};
    this.discovery = disc.enabled ? new FlexDiscovery(this.radios, disc) : null;
    this.control = control && cfg.control ? new ControlServer(this, { host, port: cfg.control.port }) : null;
  }

  dc3(name) {
    const d = this.devices.find(x => x.name === name);
    if (!d) throw new Error(`no DC3 device ${name}`);
    return d;
  }

  flex(id = 1) {
    const r = this.radios.find(x => x.id === id);
    if (!r) throw new Error(`no Flex radio ${id}`);
    return r;
  }

  async start() {
    for (const part of [...this.devices, ...this.radios, this.web]) if (part) await part.start();
    if (this.discovery) this.discovery.start();
    if (this.control) await this.control.start();
    return this;
  }

  async stop() {
    if (this.control) await this.control.stop();
    if (this.discovery) this.discovery.stop();
    for (const d of this.devices) d.ptt.stop();
    await Promise.all([...this.devices, ...this.radios, this.web].filter(Boolean).map(p => p.stop()));
  }

  snapshot() {
    return {
      dc3: this.devices.map(d => d.snapshot()),
      flex: this.radios.map(r => r.snapshot()),
      web: this.web ? this.web.snapshot() : null,
    };
  }
}

async function startStation(cfg = loadConfig(), options) {
  return new Station(cfg, options).start();
}

module.exports = { Station, startStation, loadConfig, validateConfig, DEFAULT_CONFIG };
