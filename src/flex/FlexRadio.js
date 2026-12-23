'use strict';
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { keep } = require('../keep');

// SmartSDR TCP API as far as SSA² uses it. Base: dm5xx/bumblebee tools/flexsim/flex-radio.js (verified against a
// real radio); interlock, slice tune/set, xmit and keepalive from the SmartSDR API wiki (TCPIP-interlock.md,
// TCPIP-slice.md, TCPIP-xmit.md, TCPIP-keepalive.md). Error codes: Known-API-Responses.md / TCPIP-interlock.md.
const API_VERSION = '1.4.0.0';
const LETTERS = 'ABCDEFGH';
const ANTENNAS = 'ANT1,ANT2';
const STEP_MS = 100;            // delay between the interlock states of one key/unkey (bumblebee flexsim)
const KEEPALIVE_MS = 15000;     // TCPIP-keepalive: disconnect after 15 s without ping
const ERR = { malformed: '50000016', params: '5000002C', badId: '5000008D' };

const randomHandle = () => Math.floor(Math.random() * 0x100000000).toString(16).toUpperCase().padStart(8, '0');

/**
 * One simulated FlexRadio. Several clients may connect (as a real radio). Unknown commands are acknowledged with
 * R<seq>|0| and only logged (bumblebee flexsim behaviour).
 *
 * Interlock model (TCPIP-interlock.md): AMP interlocks start NOT_READY and fall back to it after every
 * transmission; ANT interlocks start READY and only the client changes them. A PTT while any enabled interlock is
 * not ready stays in PTT_REQUESTED (no RF) until all are ready. Simulator assumption (not in the wiki): not_ready
 * during TRANSMITTING drops back to PTT_REQUESTED; interlocks survive a client disconnect.
 *
 * Events: 'change' (snapshot), 'log' ({dir, text}).
 */
class FlexRadio extends EventEmitter {
  constructor(config, { host = '127.0.0.1', keepaliveMs = KEEPALIVE_MS } = {}) {
    super();
    this.id = config.id;
    this.name = config.name || 'FLEX-SIM';
    this.serial = config.serial || `SIM-000${config.id}`;
    this.model = config.model || 'FLEX-6600';
    this.callsign = config.callsign || 'SIM';
    this.version = config.version || '3.8.20.0';
    this.host = host;
    this.port = config.port;
    this.keepaliveMs = keepaliveMs;
    this.server = null;
    this.clients = new Set();
    this.slices = (config.slices || [{ hz: 14200000, mode: 'USB' }]).map(s => ({ antenna: 'ANT1', ...s }));
    this.txSlice = config.txSlice || 0;
    this.ptt = false;             // requested by PTT/xmit
    this.state = 'READY';
    this.interlocks = new Map();  // id -> {type, name, serial, ready, enabled}
    this.nextInterlock = 1;
    this.timers = [];
    this.commands = [];           // every command line, for tests
  }

  get online() { return this.server !== null; }
  /** RF goes out only in TRANSMITTING. */
  get rf() { return this.state === 'TRANSMITTING'; }

  async start() {
    if (this.server) return;
    const server = net.createServer(socket => this.#accept(socket));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => { server.off('error', reject); resolve(); });
    });
    this.port = server.address().port;
    this.server = server;
    this.#changed();
  }

  async stop() {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.#cancel();
    for (const c of this.clients) { clearTimeout(c.keepalive); c.socket.destroy(); }
    this.clients.clear();
    await new Promise(resolve => server.close(() => resolve()));
    this.#changed();
  }

  async setOnline(on) { return on ? this.start() : this.stop(); }

  // ---- simulation controls (sim page, tests)

  setPtt(on) {
    this.ptt = !!on;
    this.#evaluate();
  }

  setTxSlice(index) {
    if (!this.slices[index] || index === this.txSlice) return;
    const previous = this.txSlice;
    this.txSlice = index;
    this.#publishSlice(previous);
    this.#publishSlice(index);
    this.#changed();
  }

  updateSlice(index, fields) {
    if (!this.slices[index]) return false;
    Object.assign(this.slices[index], fields);
    this.#publishSlice(index);
    this.#changed();
    return true;
  }

  /** Replaces the slice list; removed slices are reported with in_use=0. */
  setSlices(slices) {
    const old = this.slices.length;
    this.slices = slices.map(s => ({ antenna: 'ANT1', ...s }));
    if (this.txSlice >= this.slices.length) this.txSlice = 0;
    for (let i = 0; i < Math.max(old, this.slices.length); i++) this.#publishSlice(i);
    this.#changed();
  }

  removeInterlock(id) { this.interlocks.delete(id); this.#evaluate(); }

  snapshot() {
    return {
      id: this.id, name: this.name, serial: this.serial, host: this.host, port: this.port, online: this.online,
      clients: [...this.clients].map(c => c.address), ptt: this.ptt, state: this.state, rf: this.rf,
      txSlice: this.txSlice, slices: this.slices.map((s, i) => ({ letter: LETTERS[i], ...s })),
      interlocks: [...this.interlocks].map(([id, il]) => ({ id, ...il })),
    };
  }

  // ---- protocol

  #accept(socket) {
    const client = { socket, handle: randomHandle(), address: `${socket.remoteAddress.replace(/^::ffff:/, '')}:${socket.remotePort}`, slices: false, radio: false, keepalive: null };
    this.clients.add(client);
    socket.setNoDelay(true);
    let pending = '';
    socket.on('data', data => {
      pending += data.toString('latin1');
      let i;
      while ((i = pending.search(/[\r\n]/)) >= 0) {  // terminator 0x0D, 0x0A or both
        const line = pending.slice(0, i).trim();
        pending = pending.slice(i + 1);
        if (line) this.#command(client, line);
      }
      if (pending.length > 4096) pending = '';
    });
    socket.on('error', () => {});
    socket.on('close', () => { clearTimeout(client.keepalive); if (this.clients.delete(client)) this.#changed(); });
    this.#write(client, `V${API_VERSION}`);
    this.#write(client, `H${client.handle}`);
    this.#changed();
  }

  #command(client, line) {
    const m = /^CD?(\d+)\|(.*)$/.exec(line);
    if (!m) return;
    const [, seq, cmd] = m;
    keep(this.commands, cmd);
    this.emit('log', { dir: 'in', text: line });
    const reply = (code = '0', message = '') => this.#write(client, `R${seq}|${code}|${message}`);
    const words = cmd.trim().split(/\s+/);
    if (client.keepalive) this.#armKeepalive(client);

    if (cmd === 'info') {
      return reply('0', `model="${this.model}",chassis_serial="${this.serial}",callsign="${this.callsign}",name="${this.name}"`);
    }
    if (cmd === 'sub slice all') {
      reply();
      client.slices = true;
      return this.slices.forEach((_, i) => this.#write(client, this.#sliceStatus(client, i)));
    }
    if (cmd === 'sub radio all') {
      reply();
      client.radio = true;
      return this.#write(client, this.#interlockStatus());
    }
    if (cmd === 'keepalive enable') { reply(); return this.#armKeepalive(client); }
    if (cmd === 'keepalive disable') { reply(); clearTimeout(client.keepalive); client.keepalive = null; return; }
    if (words[0] === 'interlock') return this.#interlockCommand(words, reply);
    if (words[0] === 'slice' && words[1] === 'tune') {  // slice tune <n> <MHz>
      const ok = words.length >= 4 && this.updateSlice(Number(words[2]), { hz: Math.round(Number(words[3]) * 1e6) });
      return ok ? reply() : reply(ERR.params);
    }
    if (words[0] === 'slice' && words[1] === 'set') {  // slice set <n> key=value ...
      const index = Number(words[2]), fields = {};
      for (const kv of words.slice(3)) {
        const [k, v] = kv.split('=');
        if (k === 'mode') fields.mode = v;
        if (k === 'txant') fields.antenna = v;
        if (k === 'tx' && v === '1') this.setTxSlice(index);
      }
      return this.slices[index] ? (this.updateSlice(index, fields), reply()) : reply(ERR.params);
    }
    if (words[0] === 'xmit' && (words[1] === '0' || words[1] === '1')) { reply(); return this.setPtt(words[1] === '1'); }
    reply();
  }

  #interlockCommand(words, reply) {
    const sub = words[1];
    if (sub === 'create') {
      const args = Object.fromEntries(words.slice(2).map(kv => kv.split('=')));
      if (!args.type || !args.name || !args.serial) return reply(ERR.params);
      const type = args.type.toUpperCase();
      if (type !== 'AMP' && type !== 'ANT') return reply(ERR.malformed);
      const id = this.nextInterlock++;
      this.interlocks.set(id, { type, name: args.name, serial: args.serial, ready: type === 'ANT', enabled: true });
      reply('0', String(id));
      return this.#evaluate();
    }
    if (['ready', 'not_ready', 'enable', 'disable', 'remove'].includes(sub)) {
      if (words.length !== 3) return reply(ERR.params);
      const id = Number(words[2]), il = this.interlocks.get(id);
      if (!il) return reply(ERR.badId);
      if (sub === 'ready') il.ready = true;
      if (sub === 'not_ready') il.ready = false;
      if (sub === 'disable') il.enabled = false;
      if (sub === 'enable') { il.enabled = true; il.ready = il.type === 'ANT'; }  // "state right after creation"
      if (sub === 'remove') this.interlocks.delete(id);
      reply();
      return this.#evaluate();
    }
    reply();  // timeout, txreq settings ...: acknowledged, not simulated
  }

  /** Recomputes the interlock state from PTT and the interlocks, stepping like a real radio. */
  #evaluate() {
    const blocker = [...this.interlocks.values()].find(il => il.enabled && !il.ready);
    let target;
    if (this.ptt) target = blocker ? 'PTT_REQUESTED' : 'TRANSMITTING';
    else target = 'READY';
    if (target === this.state && !this.timers.length) return this.#changed();
    this.#cancel();
    if (target === 'TRANSMITTING' && this.state !== 'PTT_REQUESTED') {
      this.#setState('PTT_REQUESTED', blocker);
      this.timers.push(setTimeout(() => { this.timers = []; this.#setState('TRANSMITTING'); }, STEP_MS));
    } else if (target === 'READY' && this.state === 'TRANSMITTING') {
      this.#setState('UNKEY_REQUESTED');
      this.timers.push(setTimeout(() => { this.timers = []; this.#endTx(); }, STEP_MS));
    } else if (target === 'READY') {
      this.#endTx();
    } else {
      this.#setState(target, blocker);
    }
  }

  /** AMP interlocks go back to NOT_READY at the end of every transmission (TCPIP-interlock.md). */
  #endTx() {
    const wasKeyed = this.state !== 'READY';
    if (wasKeyed) for (const il of this.interlocks.values()) if (il.type === 'AMP') il.ready = false;
    this.#setState('READY');
  }

  #setState(state, blocker) {
    this.state = state;
    this.reason = blocker && state === 'PTT_REQUESTED' ? `${blocker.type}:${blocker.name}` : '';
    for (const c of this.clients) if (c.radio) this.#write(c, this.#interlockStatus());
    this.#changed();
  }

  #interlockStatus() {
    return `S0|interlock state=${this.state}${this.reason ? ' reason=' + this.reason : ''} tx_allowed=1`;
  }

  #sliceStatus(client, index) {
    const s = this.slices[index];
    if (!s) return `S${client.handle}|slice ${index} in_use=0`;
    return `S${client.handle}|slice ${index} in_use=1 RF_frequency=${(s.hz / 1e6).toFixed(6)} mode=${s.mode} ` +
      `rxant=${s.antenna} txant=${s.antenna} tx=${index === this.txSlice ? 1 : 0} index_letter=${LETTERS[index]} ` +
      `ant_list=${ANTENNAS} tx_ant_list=${ANTENNAS}`;
  }

  #publishSlice(index) {
    for (const c of this.clients) if (c.slices) this.#write(c, this.#sliceStatus(c, index));
  }

  #armKeepalive(client) {
    clearTimeout(client.keepalive);
    client.keepalive = setTimeout(() => { this.emit('log', { dir: 'out', text: `keepalive timeout ${client.address}` }); client.socket.destroy(); }, this.keepaliveMs);
  }

  #write(client, line) {
    if (client.socket.destroyed) return;
    client.socket.write(line + '\n');
    this.emit('log', { dir: 'out', text: line });
  }

  #cancel() { this.timers.forEach(clearTimeout); this.timers = []; }
  #changed() { this.emit('change', this.snapshot()); }
}

module.exports = { FlexRadio, LETTERS, ERR };
