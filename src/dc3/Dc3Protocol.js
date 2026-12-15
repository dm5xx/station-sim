'use strict';

// Texts and command parsing of DeviceClass3 src/core/DeviceApi.cpp (handleHttp, handleWs). No network here.
const REJECTED = '{"Status": "Rejected"}';
const OK = '{"Status": "OK"}';
const LOCKING = on => `{"Lockingstatus": ${on ? 1 : 0}}`;
const RESET_DELAY_MS = 3000;  // DeviceApi::kResetDelayMs

/** StringView::toUnsigned: 1-10 digits only, value <= max; anything else is invalid (null). */
function number(text, max) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 10 || !/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= max ? value : null;
}

const json = body => ({ status: 200, contentType: 'application/json', body });
const notFound = () => ({ status: 404, contentType: 'text/plain', body: '' });

/**
 * One device's v1 API on top of a BankModel and a PttMonitor.
 * Hooks: broadcast(text) to every WebSocket client, restart() after "/Reset" or "R".
 */
class Dc3Protocol {
  constructor(model, ptt, { broadcast, restart, clientCount }) {
    this.model = model;
    this.ptt = ptt;
    this.broadcast = broadcast;
    this.restart = restart;
    this.clientCount = clientCount;
    this.reject = false;  // simulation: refuse every switching command as the model would on a rule violation
  }

  #setValue(value, bank) { return !this.reject && this.model.setValue(value, bank); }
  #setPin(pin, bank, on) { return !this.reject && this.model.setPin(pin, bank, on); }

  /** @returns {{status:number, contentType:string, body:string}} */
  handleHttp(path) {
    const m = this.model;
    const seg = path.split('/');  // "/Set1/5" -> ["", "Set1", "5"]
    if (path === '/Get/') return json(m.statusJson());
    if (!m.deviceLocked && path.startsWith('/Set')) {
      const bank = number(seg[1].slice(3), 255), value = number(seg[2], 0xFFFF);
      const ok = bank !== null && value !== null && this.#setValue(value, bank);
      return json(ok ? m.statusJson() : REJECTED);
    }
    if (!m.deviceLocked && path.startsWith('/set')) {
      const bank = number(seg[1].slice(3), 255), pin = number(seg[2], 15), on = number(seg[3], 1);
      const ok = bank !== null && pin !== null && on !== null && this.#setPin(pin, bank, on === 1);
      return json(ok ? m.statusJson() : REJECTED);
    }
    if (path === '/Lock') { m.deviceLocked = true; return json(LOCKING(true)); }
    if (path === '/UnLock') { m.deviceLocked = false; return json(LOCKING(false)); }
    if (path === '/Reset') { this.restart(RESET_DELAY_MS); return json(OK); }
    if (!m.deviceLocked && path.startsWith('/LIG')) {
      const rule = number(seg[2], 2), off = number(seg[3], 1);
      if (rule === null || off === null) return json(REJECTED);
      m.overrides[rule] = off === 1;
      return json(OK);
    }
    return notFound();
  }

  /** WebSocket text from a client; replies go out as broadcasts (as the firmware). */
  handleWs(text) {
    const m = this.model;
    const [cmd, a, b, c, d] = text.split('/');
    const has = n => text.split('/').length > n;
    const unlocked = !m.deviceLocked;
    const status = () => this.broadcast(m.statusJson());
    if (cmd === 'G') return status();
    if (cmd === 'S') {
      if (!has(2)) return;
      const bank = number(a, 255), value = number(b, 0xFFFF);
      if (unlocked && bank !== null && value !== null) this.#setValue(value, bank);
      return status();  // also after invalid input: the clients see that nothing changed
    }
    if (cmd === 's') {
      if (!has(3)) return;
      const bank = number(a, 255), pin = number(b, 15), on = number(c, 1);
      if (unlocked && bank !== null && pin !== null && on !== null) this.#setPin(pin, bank, on === 1);
      return status();
    }
    if (cmd === 'X') {
      if (!has(3)) return;
      const radio = number(c, 2), bank = number(a, 255), value = number(b, 0xFFFF);
      if (unlocked && radio !== null && this.#radioIsFree(radio) && bank !== null && value !== null) this.#setValue(value, bank);
      return status();
    }
    if (cmd === 'x') {
      if (!has(4)) return;
      const radio = number(d, 2), bank = number(a, 255), pin = number(b, 15), on = number(c, 1);
      if (unlocked && radio !== null && this.#radioIsFree(radio) && bank !== null && pin !== null && on !== null) this.#setPin(pin, bank, on === 1);
      return status();
    }
    if (cmd === 'L') {
      const lock = has(1) ? number(a, 1) : null;
      if (lock === null) return;  // only L/1 and L/0
      m.deviceLocked = lock === 1;
      return this.broadcast(LOCKING(m.deviceLocked));
    }
    if (cmd === 'R') return this.restart(RESET_DELAY_MS);
    if (cmd === 'C') return this.broadcast(`{ "Count": ${this.clientCount()},\n "Free":180000}`);
  }

  /** v1: (radio 1 && !PTT1) || (radio 2 && !PTT2); other radio numbers never switch. */
  #radioIsFree(radio) {
    return (radio === 1 && !this.ptt.active(0)) || (radio === 2 && !this.ptt.active(1));
  }
}

module.exports = { Dc3Protocol, REJECTED, OK, LOCKING, number };
