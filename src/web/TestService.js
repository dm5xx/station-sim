'use strict';
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { keep } = require('../keep');

/**
 * HTTP target for SSA² check steps and HTTP-GET steps. Each route (exact path, any method) answers as configured:
 *   { status: 200, json: {...} | text: '...', headers: {}, delayMs: 0, unreachable: false }
 * unreachable = the connection is dropped without an answer. Unknown paths: 404 "not found".
 * Every request is recorded (method, path, query, headers, body) so tests can check fire-and-forget calls.
 * Events: 'change', 'log' ({dir, text}).
 */
class TestService extends EventEmitter {
  constructor(config, { host = '127.0.0.1' } = {}) {
    super();
    this.host = host;
    this.port = config.port;
    this.routes = new Map(Object.entries(config.routes || {}));
    this.calls = [];
    this.server = null;
  }

  get online() { return this.server !== null; }
  get url() { return `http://${this.host}:${this.port}`; }

  async start() {
    if (this.server) return;
    const server = http.createServer((req, res) => this.#handle(req, res));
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
    await new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    this.#changed();
  }

  async setOnline(on) { return on ? this.start() : this.stop(); }

  setRoute(path, spec) { this.routes.set(path, spec); this.#changed(); }
  removeRoute(path) { this.routes.delete(path); this.#changed(); }
  clearCalls() { this.calls = []; this.#changed(); }
  callsTo(path) { return this.calls.filter(c => c.path === path); }

  snapshot() {
    return { host: this.host, port: this.port, online: this.online, routes: Object.fromEntries(this.routes), calls: this.calls.slice(-50) };
  }

  #handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('bad request'); return; // "//" is no URL
    }
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const call = { method: req.method, path: url.pathname, query: url.search, headers: req.headers, body: Buffer.concat(chunks).toString(), at: Date.now() };
      keep(this.calls, call);
      this.emit('log', { dir: 'in', text: `${req.method} ${url.pathname}${url.search}` });
      const spec = this.routes.get(url.pathname);
      if (!spec) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); this.#changed(); return; }
      setTimeout(() => {
        if (spec.unreachable) { req.socket.destroy(); this.#changed(); return; }
        // A route comes from a test, the control API or the config file. One that Node cannot send (status 99, a
        // header name with a space) throws here, in a timer: without the catch that ends the whole simulator.
        try {
          const isJson = spec.json !== undefined;
          const body = isJson ? JSON.stringify(spec.json) : String(spec.text ?? '');
          res.writeHead(spec.status ?? 200, { 'Content-Type': isJson ? 'application/json' : 'text/plain', ...(spec.headers || {}) });
          res.end(body);
        } catch (err) {
          this.emit('log', { dir: 'out', text: `route ${url.pathname} cannot be answered: ${err.message}` });
          if (res.headersSent) req.socket.destroy();
          else { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('bad route in the simulator'); }
        }
        this.#changed();
      }, spec.delayMs || 0);
    });
  }

  #changed() { this.emit('change', this.snapshot()); }
}

module.exports = { TestService };
