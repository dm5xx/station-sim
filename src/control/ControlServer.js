'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const PAGE = path.join(__dirname, '..', '..', 'public', 'index.html');
const MAX_BODY = 64 * 1024;

/**
 * Sim page and control API (localhost by default):
 *   GET  /                 sim page
 *   GET  /api/state        snapshot of every part
 *   POST /api/dc3/<name>   {online, delayMs, reject, apiVersion ("1.0" | null), ptt:{index, pressed}, bank:{bank, value},
 *                           key:{bank, key, on}, input:{bank, mask | null}} (key numbers: dc3/KeyLayout.js)
 *   POST /api/flex/<id>    {online, ptt, txSlice, slice:{index, hz, mode}, removeInterlock}
 *   POST /api/web          {online, route:{path, spec}, removeRoute, clearCalls}
 *   WS   /live             {type:'state', data} at connect, then {type:'dc3'|'flex'|'web', data} and {type:'log', ...}
 */
class ControlServer {
  constructor(station, { host, port }) {
    this.station = station;
    this.host = host;
    this.port = port;
  }

  get url() { return `http://${this.host}:${this.port}`; }

  async start() {
    this.server = http.createServer((req, res) => this.#handle(req, res).catch(err => send(res, 500, { error: err.message })));
    this.wss = new WebSocketServer({ server: this.server, path: '/live' });
    this.wss.on('connection', ws => ws.send(JSON.stringify({ type: 'state', data: this.station.snapshot() })));
    const s = this.station;
    s.devices.forEach(d => {
      d.on('change', data => this.#push({ type: 'dc3', data }));
      d.on('log', e => this.#push({ type: 'log', source: d.name, ...e }));
    });
    s.radios.forEach(r => {
      r.on('change', data => this.#push({ type: 'flex', data }));
      r.on('log', e => this.#push({ type: 'log', source: `Flex ${r.id}`, ...e }));
    });
    if (s.web) {
      s.web.on('change', data => this.#push({ type: 'web', data }));
      s.web.on('log', e => this.#push({ type: 'log', source: 'Web', ...e }));
    }
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => { this.server.off('error', reject); resolve(); });
    });
    this.port = this.server.address().port;
  }

  async stop() {
    if (!this.server) return;
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
    await new Promise(resolve => { this.server.close(() => resolve()); this.server.closeAllConnections(); });
    this.server = null;
  }

  #push(msg) {
    const text = JSON.stringify(msg);
    for (const ws of this.wss.clients) if (ws.readyState === ws.OPEN) ws.send(text);
  }

  async #handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      return send(res, 400, { error: 'bad request target' }); // "//" is no URL
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return fs.readFile(PAGE, (err, data) => {
        if (err) return send(res, 500, { error: 'sim page missing' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(data);
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, this.station.snapshot());
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
    const body = await readJson(req);
    if (body === undefined) return send(res, 400, { error: 'body must be JSON' });
    const [, , kind, key] = url.pathname.split('/').map(decodeURIComponent);
    const s = this.station;
    if (kind === 'dc3') {
      const d = s.devices.find(x => x.name === key);
      if (!d) return send(res, 404, { error: `no DC3 device ${key}` });
      if (body.delayMs !== undefined) d.setDelay(body.delayMs);
      if (body.reject !== undefined) d.reject = body.reject;
      if (body.apiVersion !== undefined) d.apiVersion = body.apiVersion;
      if (body.ptt) { if (!d.setPtt(body.ptt.index, body.ptt.pressed)) return send(res, 409, { error: 'PTT missing or not connected' }); }
      if (body.bank) d.setBank(body.bank.bank, body.bank.value);
      if (body.input) { if (!d.setInput(body.input.bank, body.input.mask)) return send(res, 409, { error: 'no such input bank, or the mask is not 0-65535 / null' }); }
      if (body.key) d.setKey(body.key.bank, body.key.key, body.key.on);
      if (body.online !== undefined) await d.setOnline(body.online);
      return send(res, 200, d.snapshot());
    }
    if (kind === 'flex') {
      const r = s.radios.find(x => String(x.id) === key);
      if (!r) return send(res, 404, { error: `no Flex radio ${key}` });
      if (body.ptt !== undefined) r.setPtt(body.ptt);
      if (body.txSlice !== undefined) r.setTxSlice(body.txSlice);
      if (body.slice) { const { index, ...fields } = body.slice; r.updateSlice(index, fields); }
      if (body.removeInterlock !== undefined) r.removeInterlock(body.removeInterlock);
      if (body.online !== undefined) await r.setOnline(body.online);
      return send(res, 200, r.snapshot());
    }
    if (kind === 'web' && s.web) {
      if (body.route) s.web.setRoute(body.route.path, body.route.spec);
      if (body.removeRoute) s.web.removeRoute(body.removeRoute);
      if (body.clearCalls) s.web.clearCalls();
      if (body.online !== undefined) await s.web.setOnline(body.online);
      return send(res, 200, s.web.snapshot());
    }
    return send(res, 404, { error: 'not found' });
  }
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise(resolve => {
    let text = '';
    req.on('data', c => { text += c; if (text.length > MAX_BODY) req.destroy(); });
    req.on('close', () => resolve(undefined)); // destroyed (too large) or aborted: 'end' never comes
    req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { resolve(undefined); } });
  });
}

module.exports = { ControlServer };
