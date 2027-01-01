'use strict';
const { KeyLayout } = require('./KeyLayout');

const PINS = 16;
const NEVER = -Infinity;
const has = (mask, pin) => ((mask >> pin) & 1) === 1;

/**
 * Relays that go on later (API 1.2, "W<bank>"): the rules "pause" and "delay" of settings "outputRules", ported from
 * DeviceClass3 src/core/OutputFunctions.cpp (holdBack, switched, verdict). The other functions (autoOff, pulse, follow,
 * followPtt, followLock) are not simulated.
 *   {"do": "pause", "bank", "pins", "ms", "onPtt": "switch"|"drop"}  on only ms after the last of them went off
 *   {"do": "delay", "bank", "pins", "ms"}                            on ms after the command, never under RF
 */
class OutputTiming {
  /** @param {object[]} rules settings outputRules  @param {KeyLayout} layout  @param {() => number} now */
  constructor(rules, layout, now = Date.now) {
    this.rules = (rules || []).filter(r => r.do === 'pause' || r.do === 'delay')
      .map(r => ({ kind: r.do, bank: r.bank, pins: r.pins, ms: r.ms ?? 30, drop: r.onPtt === 'drop', offAt: NEVER }));
    this.layout = layout;
    this.now = now;
    this.since = new Map(); // "bank:pin" -> ordered at
  }

  get active() { return this.rules.length > 0; }

  timedPins(bank) { return this.rules.reduce((m, r) => (r.bank === bank ? m | r.pins : m), 0); }
  /** The status of this bank has the field "W<bank>". */
  mayWait(bank) { return this.timedPins(bank) !== 0; }

  /** Relays of `target` that have to wait. `on` / `waiting`: before the command. */
  holdBack(bank, on, waiting, target) {
    const timed = this.timedPins(bank);
    if (timed === 0) return 0;
    const now = this.now(), before = on | waiting;
    let added = target & ~before, leaving = on & ~target;
    for (let g = 0; g < 4; g++) {
      const mask = KeyLayout.groupMask(g);
      if (!this.layout.isBcd(bank, g) || ((target ^ before) & mask) === 0 || (target & timed & mask) === 0) continue;
      added |= target & mask; // a new code goes through 0, also for a relay both codes use
      leaving |= on & mask;
    }
    let hold = 0;
    for (const r of this.rules) {
      if (r.bank !== bank || !(r.pins & added)) continue;
      if (r.kind === 'delay' || (r.pins & leaving) !== 0 || now - r.offAt < r.ms) hold |= r.pins & added;
    }
    for (let p = 0; p < PINS; p++) if (has(hold, p)) this.since.set(`${bank}:${p}`, now);
    return (waiting & target) | hold;
  }

  /** The outputs of a bank changed. */
  switched(bank, before, after) {
    for (const r of this.rules) if (r.bank === bank && r.pins & before & ~after) r.offAt = this.now();
  }

  /** @returns {{on:number, drop:number}} what to do now with the waiting relays; keyed = PTT pressed, busy = hold time too */
  due(bank, waiting, { keyed, busy }) {
    const now = this.now();
    let on = 0, drop = 0;
    for (let p = 0; p < PINS; p++) {
      if (!has(waiting, p)) continue;
      const mine = this.rules.filter(r => r.bank === bank && has(r.pins, p));
      const delayed = mine.some(r => r.kind === 'delay');
      if (keyed && !delayed) {
        if (mine.some(r => r.drop)) drop |= 1 << p;
        else on |= 1 << p; // the antenna must not be missing under RF
        continue;
      }
      const due = mine.every(r => now - (r.kind === 'delay' ? this.since.get(`${bank}:${p}`) : r.offAt) >= r.ms);
      if (due && !(delayed && busy)) on |= 1 << p;
    }
    return { on, drop };
  }
}

module.exports = { OutputTiming };
