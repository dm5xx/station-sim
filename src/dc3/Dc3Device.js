'use strict';
const http = require('node:http');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { WebSocketServer } = require('ws');
const { BankModel } = require('./BankModel');
const { PttMonitor } = require('./PttMonitor');
const { Dc3Protocol, API_VERSION } = require('./Dc3Protocol');
const { keep } = require('../keep');

const WS_PATH = '/xxws';
const OUTPUT_POLL_MS = 10; // relays that wait (settings outputRules)
const MAX_WS_CLIENTS = 8;  // MongooseServer Options::maxWsClients
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', Connection: 'close' };
const PREFLIGHT = { ...CORS, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*, Authorization' };

/**
 * One simulated DC3 / qro.cz controller on its own port: v1 HTTP API, WebSocket /xxws (the requested
 * subprotocol is echoed like Mongoose's mg_ws_upgrade), PTT push, optional UDP status beacon.
 * caesar devices also answer GET /api/settings and /api/info (read only, as far as SSA² needs labels).
 *
 * Simulation knobs: online, delayMs (every reply), reject (refuse switching), PTT press/release, apiVersion
 * (config "apiVersion": "<major>.<minor>" or null = firmware before API 1.0; default "1.2" for kind caesar, null for
 * kind porcellus), setInput (config "inputs": {"on": [mask | null per input bank], "radios": 0-4 with band data}).
 * Settings "outputRules" pause and delay work (OutputTiming): such relays wait as "W<bank>" and are pushed when they go on.
 * Events: 'change' (state for the sim page), 'log' ({dir, via, text}).
 */
class Dc3Device extends EventEmitter {
  constructor(config, { host = '127.0.0.1', holdMs } = {}) {
    super();
    this.config = config;
    this.name = config.name;
    this.host = host;
    this.port = config.port;
    this.kind = config.kind || 'caesar';
    this.settings = normalizeSettings(config.settings || {});
    this.delayMs = config.delayMs || 0;
    this.sockets = new Set();
    this.received = [];  // {via, text} of every command, for tests
    this.server = null;
    this.ptt = new PttMonitor(this.settings.ptts, {
      connected: config.pttConnected !== false, holdMs: holdMs ?? config.pttHoldMs ?? 1000,
      send: text => { this.#broadcast(text); this.#changed(); },
    });
    this.model = new BankModel(this.settings, this.ptt);
    if (config.inputs) this.model.inputs = inputsOf(config.inputs);
    this.protocol = new Dc3Protocol(this.model, this.ptt, {
      broadcast: text => this.#broadcast(text),
      restart: ms => this.#restart(ms),
      clientCount: () => this.sockets.size,
      baseIpPort: () => `${this.host}:${this.port}`,
      apiVersion: config.apiVersion !== undefined ? config.apiVersion : (this.kind === 'porcellus' ? null : API_VERSION),
    });
    this.beacon = new StatusBeacon(this, config.beacon);
  }

  get online() { return this.server !== null; }
  get reject() { return this.protocol.reject; }
  get apiVersion() { return this.protocol.apiVersion; }
  set apiVersion(v) { this.protocol.apiVersion = v === null ? null : String(v); this.#changed(); }
  set reject(on) { this.protocol.reject = !!on; this.#changed(); }

  async start() {
    if (this.server) return;
    const server = http.createServer((req, res) => this.#http(req, res));
    const wss = new WebSocketServer({ noServer: true, handleProtocols: (_set, req) => req.headers['sec-websocket-protocol'] });
    server.on('upgrade', (req, socket, head) => {
      if (pathOf(req) !== WS_PATH) { socket.destroy(); return; }
      if (this.sockets.size >= MAX_WS_CLIENTS) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, ws => this.#accept(ws));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => { server.off('error', reject); resolve(); });
    });
    this.port = server.address().port;  // 0 in the config = any free port (tests)
    this.server = server;
    this.wss = wss;
    this.beacon.start();
    if (this.model.timing.active) this.outputTimer = setInterval(() => this.pollOutputs(), OUTPUT_POLL_MS);
    this.#changed();
  }

  /** Goes offline: closes the port and every connection (as a device without power). */
  async stop() {
    const server = this.server;
    if (!server) return;
    this.server = null;
    clearInterval(this.outputTimer);
    this.beacon.stop();
    for (const ws of this.sockets) ws.terminate();
    this.sockets.clear();
    await new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    this.#changed();
  }

  async setOnline(on) { return on ? this.start() : this.stop(); }

  setDelay(ms) { this.delayMs = Math.max(0, Number(ms) || 0); this.#changed(); }

  /** Simulated PTT input; false when the device has no such PTT or it is not connected. */
  setPtt(index, pressed) { const ok = this.ptt.set(index, !!pressed); this.#changed(); return ok; }

  /** Relays that waited go on when their time is over; pushes the status. Runs by itself while the device is online. */
  pollOutputs() {
    if (!this.model.poll()) return;
    this.#broadcast(this.model.statusJson());
    this.#changed();
  }

  /** Inputs of an input bank: mask, or null = its chip does not answer. false = no such input bank. */
  setInput(bank, mask) {
    const { inputs } = this.model;
    if (!inputs || !Number.isInteger(bank) || !(bank in inputs.on) || !validInput(mask)) return false;
    inputs.on[bank] = mask;
    this.#broadcast(this.model.statusJson());
    this.#changed();
    return true;
  }

  /** Sim page: changes a bank like a local operator (rules apply). Pushes the status to the clients. */
  setBank(bank, value) {
    const ok = this.model.setValue(value, bank);
    this.#broadcast(this.model.statusJson());
    this.#changed();
    return ok;
  }

  /** Sim page: one key (relay, virtual button, BCD code: KeyLayout) like a local operator. Pushes the status. */
  setKey(bank, key, on) {
    const ok = this.model.setPin(key, bank, !!on);
    this.#broadcast(this.model.statusJson());
    this.#changed();
    return ok;
  }

  snapshot() {
    return {
      name: this.name, kind: this.kind, host: this.host, port: this.port, online: this.online, delayMs: this.delayMs,
      reject: this.reject, apiVersion: this.apiVersion, locked: this.model.deviceLocked, banks: this.model.banks, values: this.model.values.map((_, b) => this.model.outputValue(b)),
      waiting: [...this.model.waiting], inputs: this.model.inputs && { ...this.model.inputs, on: [...this.model.inputs.on] },
      buttons: [...this.model.active], bcd: this.settings.bcd, virtual: this.settings.virtual,
      titles: this.settings.titles, labels: this.settings.labels, groups: this.settings.groups,
      ptts: this.settings.ptts.map((p, i) => ({ bank: p.bank, pressed: this.ptt.active(i), busy: this.ptt.busy(i) })),
      pttConnected: this.ptt.connected, clients: this.sockets.size, beacon: this.beacon.enabled,
    };
  }

  #accept(ws) {
    this.sockets.add(ws);
    ws.on('message', data => {
      const text = data.toString();
      keep(this.received, { via: 'ws', text });
      this.emit('log', { dir: 'in', via: 'ws', text });
      this.#later(() => { this.protocol.handleWs(text); this.#changed(); });
    });
    ws.on('close', () => { this.sockets.delete(ws); this.#changed(); });
    ws.on('error', () => {});
    this.#changed();
  }

  #http(req, res) {
    const pathname = pathOf(req);
    if (pathname === null) { res.writeHead(400, CORS); res.end(); return; } // a target that is no URL ("//")
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') { res.writeHead(204, PREFLIGHT); res.end(); return; }
    keep(this.received, { via: 'http', text: url.pathname });
    this.emit('log', { dir: 'in', via: 'http', text: url.pathname });
    this.#later(() => {
      const reply = this.kind === 'caesar' && req.method === 'GET' && url.pathname.startsWith('/api/')
        ? this.#api(url.pathname) : this.protocol.handleHttp(url.pathname);
      res.writeHead(reply.status, { 'Content-Type': reply.contentType, ...CORS });
      res.end(reply.body);
      this.#changed();
    });
  }

  /** caesar GET /api/settings and /api/info (WebUi.cpp; GET needs no login). */
  #api(path) {
    if (path === '/api/settings') return { status: 200, contentType: 'application/json', body: JSON.stringify(this.settings) };
    if (path === '/api/info') {
      return { status: 200, contentType: 'application/json', body: JSON.stringify({
        name: 'caesar', firmware: '0.1.0:esp32:sim', board: 'esp32', simulation: true, hostname: this.name.toLowerCase(),
        ip: this.host, banks: this.model.banks, maxPtts: 4, maxBanks: 16, wsClients: this.sockets.size,
      }) };
    }
    return { status: 404, contentType: 'application/json', body: '{"ok":false,"error":"Not found"}' };
  }

  #later(fn) { if (this.delayMs > 0) setTimeout(() => { if (this.server) fn(); }, this.delayMs); else fn(); }

  #broadcast(text) {
    this.emit('log', { dir: 'out', via: 'ws', text });
    for (const ws of this.sockets) if (ws.readyState === ws.OPEN) ws.send(text);
    this.beacon.changed();
  }

  #restart(ms) {
    this.emit('log', { dir: 'out', via: 'sim', text: `restart in ${ms} ms` });
    setTimeout(async () => {
      await this.stop();
      this.model.restarted();
      setTimeout(() => this.start().catch(() => {}), 1000);
    }, ms);
  }

  #changed() { this.emit('change', this.snapshot()); }
}

/** Path of a request, or null when its target is no URL ("//" makes `new URL` throw: that ended the process). */
function pathOf(req) {
  try {
    return new URL(req.url, 'http://x').pathname;
  } catch {
    return null;
  }
}

const validInput = mask => mask === null || (Number.isInteger(mask) && mask >= 0 && mask <= 0xFFFF);

/** Config "inputs" {on, radios}: the automatic of every radio is on after the start. */
function inputsOf({ on = [0], radios = 0 }) {
  if (!Array.isArray(on) || !on.every(validInput) || !Number.isInteger(radios) || radios < 0 || radios > 4) throw new Error('inputs must be {on: [0-65535 | null], radios: 0-4}');
  return { on: [...on], radios, auto: (1 << radios) - 1 };
}

/** caesar settings.json fields the simulator uses, with the defaults of web/index.html normalize(). */
function normalizeSettings(src) {
  const banks = src.banks || 4;
  const arr = (a, make) => Array.from({ length: banks }, (_, b) => (Array.isArray(a) && a[b] !== undefined ? a[b] : make(b)));
  return {
    v: 1,
    banks,
    titles: arr(src.titles, b => 'Switch:Bank' + b),
    labels: arr(src.labels, () => []).map(bank => Array.from({ length: 16 }, (_, p) => (bank || [])[p] || ['Antenna', String(p)])),
    disabled: arr(src.disabled, () => 0),
    groups: arr(src.groups, () => []),
    slotLocks: arr(src.slotLocks, () => []),
    lockToBank: src.lockToBank || 0,
    innerBankLock: !!src.innerBankLock,
    innerLocks: src.innerLocks || [],
    ptts: src.ptts || [],
    bcd: arr(src.bcd, () => []),
    virtual: arr(src.virtual, () => []),
    ...(src.outputRules ? { outputRules: src.outputRules } : {}),
  };
}

/**
 * UDP status beacon (DeviceClass3 core/StatusBeacon.h): {"src":"<hostname><last octet>",<G fields>} after a change
 * that stayed for cooldownS, and every heartbeatS. Off unless the device config enables it.
 */
class StatusBeacon {
  constructor(device, cfg = {}) {
    this.device = device;
    this.enabled = !!cfg.enabled;
    this.address = cfg.address || '255.255.255.255';
    this.port = cfg.port || 3334;
    this.cooldownMs = (cfg.cooldownS ?? 2) * 1000;
    this.heartbeatMs = (cfg.heartbeatS ?? 60) * 1000;
    this.sent = 0;
  }

  start() {
    if (!this.enabled) return;
    this.socket = dgram.createSocket('udp4');
    this.socket.on('error', () => {});
    this.socket.bind(() => { this.socket.setBroadcast(true); this.#send(); });
    this.heartbeat = setInterval(() => this.#send(), this.heartbeatMs);
  }

  stop() {
    clearInterval(this.heartbeat);
    clearTimeout(this.cooldown);
    if (this.socket) this.socket.close();
    this.socket = null;
  }

  changed() {
    if (!this.socket) return;
    clearTimeout(this.cooldown);
    this.cooldown = setTimeout(() => this.#send(), this.cooldownMs);
  }

  #send() {
    if (!this.socket) return;
    const octet = Number(this.device.host.split('.').pop()) || '';
    const text = `{"src":"${this.device.name.toLowerCase()}${octet}",${this.device.model.statusFields()}}`;
    this.socket.send(text, this.port, this.address, () => { this.sent++; });
  }
}

module.exports = { Dc3Device, normalizeSettings };
