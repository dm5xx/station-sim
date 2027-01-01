'use strict';
const { KeyLayout, FIRST_BUTTON, FIRST_BCD, KEYS } = require('./KeyLayout');
const { OutputTiming } = require('./OutputTiming');

const PINS = 16;
const bit = (value, pin) => ((value >> pin) & 1) === 1;
const count = value => { let n = 0; for (let v = value; v; v &= v - 1) n++; return n; };

/**
 * Switching rules of a DeviceClass3 device, ported from DeviceClass3 src/core/BankModel.cpp (no own rules):
 * banks of 16 outputs, exclusive groups, interlock across banks 0..lockToBank, slot locks, inner-bank locks,
 * disabled pins, BCD groups, virtual buttons and a transmit guard. Settings use the caesar settings.json format (web/index.html normalize()).
 * `values` is what was ordered (the rules look at it), `waiting` the relays of it that are not on yet (OutputTiming);
 * outputValue() is what is on and what the status reports as "B<bank>".
 */
class BankModel {
  /**
   * @param {object} settings caesar settings.json subset: banks, disabled[b], groups[b] (pin masks),
   *   slotLocks[b][p] (bank masks), lockToBank, innerBankLock, innerLocks [[bank, pin1, pin2]], bcd[b], virtual[b],
   *   outputRules (pause, delay).
   * @param {{blocks(bank:number):boolean, transmits?(bank:number):boolean}} guard transmit guard (PttMonitor)
   * @param {() => number} now ms
   */
  constructor(settings, guard, now = Date.now) {
    this.banks = settings.banks;
    this.values = new Array(this.banks).fill(0);
    this.layout = new KeyLayout(this.banks, settings.bcd, settings.virtual);
    this.active = new Array(this.banks).fill(0); // virtual buttons that are on
    this.held = new Array(this.banks).fill(0); // relays that are on only because of them
    this.waiting = new Array(this.banks).fill(0); // ordered, but not on yet
    this.timing = new OutputTiming(settings.outputRules, this.layout, now);
    this.inputs = null; // {on: (mask|null)[], radios, auto}: devices with inputs (Dc3Device)
    this.disabled = Array.from({ length: this.banks }, (_, b) => (settings.disabled || [])[b] || 0);
    this.groups = [];
    (settings.groups || []).forEach((masks, b) => (masks || []).forEach(m => { if (count(m) >= 2) this.groups.push({ bank: b, pins: m }); }));
    this.slotLocks = Array.from({ length: this.banks }, (_, b) =>
      Array.from({ length: PINS }, (_, p) => ((settings.slotLocks || [])[b] || [])[p] || 0));
    // A slot lock always works both ways (DeviceClass3 BankModel::addSlotLock, user decision 2026-12-16).
    this.slotLocks.forEach((pins, b) => pins.forEach((mask, p) => {
      for (let x = 0; x < this.banks; x++) if (x !== b && bit(mask, x)) this.slotLocks[x][p] |= 1 << b;
    }));
    this.lockToBank = settings.lockToBank || 0;
    this.innerBankLock = !!settings.innerBankLock;
    this.innerLocks = (settings.innerLocks || []).map(([bank, pin1, pin2]) => ({ bank, pin1, pin2 }));
    // RuleOverride: Interlock, InnerBankLock, Group (/LIG/<rule>/<0|1>); live only, a restart switches them off.
    this.overrides = [false, false, false];
    this.deviceLocked = false;
    this.lockDetected = false;
    this.guard = guard;
  }

  /** `key`: relay, virtual button or BCD code (KeyLayout). false = rejected. */
  setPin(key, bank, on) {
    if (bank >= this.banks || key >= KEYS) return false;
    if (key < FIRST_BUTTON) return this.#setRelay(key, bank, on);
    if (key < FIRST_BCD) return this.#setButton(key - FIRST_BUTTON, bank, on);
    return this.#setCode((key - FIRST_BCD) >> 4, (key - FIRST_BCD) & 0xF, bank, on);
  }

  #setRelay(pin, bank, on) {
    if (bit(this.layout.bcdPins(bank), pin)) return false;
    if (!on && bit(this.layout.pinsOf(bank, this.active[bank]), pin)) return false;
    if (on && bit(this.disabled[bank], pin)) return false;
    if (on && !this.overrides[0] && this.#interlocked(pin, bank)) return this.#rejectLocked();
    if (this.innerBankLock && !this.overrides[1] && on && this.#innerLocked(pin, bank, this.values[bank])) return this.#rejectLocked();
    if (this.guard.blocks(bank)) return false;
    const next = this.#state(bank);
    if (on) this.#displace(bank, next, 1 << pin);
    next.relays = on ? next.relays | (1 << pin) : next.relays & ~(1 << pin);
    next.held &= ~(1 << pin); // switched by itself from now on
    return this.#put(bank, next);
  }

  #setButton(button, bank, on) {
    const pins = this.layout.buttonPins(bank, button);
    if (!pins) return false;
    const before = this.#state(bank);
    const next = { ...before };
    if (on) {
      const added = pins & ~before.relays;
      if (added & this.disabled[bank]) return false;
      for (let pin = 0; pin < PINS; pin++) {
        if (!bit(pins, pin)) continue;
        if (!this.overrides[2] && this.#groupViolated(pin, bank, pins)) return false;
        if (!bit(added, pin)) continue;
        if (!this.overrides[0] && this.#interlocked(pin, bank)) return this.#rejectLocked();
        if (this.innerBankLock && !this.overrides[1] && this.#innerLocked(pin, bank, pins | before.relays)) return this.#rejectLocked();
      }
      this.#displace(bank, next, pins);
      next.relays |= pins;
      next.active |= 1 << button;
      next.held |= pins & ~(before.relays & ~before.held);
    } else {
      this.#release(bank, next, 1 << button);
    }
    if (this.guard.blocks(bank)) return false;
    return this.#put(bank, next);
  }

  #setCode(group, code, bank, on) {
    if (!this.layout.hasCode(bank, group, code)) return false;
    const next = this.#state(bank);
    const before = next.relays;
    const current = KeyLayout.codeOf(before, group);
    if (on || current === code) {
      const wanted = on ? code : 0;
      if (wanted !== current && !this.overrides[0] && this.#codeInterlocked(group, wanted, bank)) return this.#rejectLocked();
      next.relays = (before & ~KeyLayout.groupMask(group)) | (wanted << (4 * group));
    }
    if (next.relays & ~before & this.disabled[bank]) return false;
    if (this.guard.blocks(bank)) return false;
    return this.#put(bank, next);
  }

  setValue(value, bank) {
    if (bank >= this.banks) return false;
    const changed = this.values[bank] ^ value;
    if (changed & value & this.disabled[bank]) return false;
    if (!this.layout.codesValid(bank, value)) return false;
    if (value !== 0 && this.layout.pinsOf(bank, this.active[bank]) & ~value) return false; // a button needs that relay
    const bcd = this.layout.bcdPins(bank);
    let locked = false, groupBroken = false;
    for (let pin = 0; pin < PINS; pin++) {
      if (!bit(changed, pin)) continue;
      const on = bit(value, pin), group = pin >> 2;
      if (!this.overrides[0] && (bit(bcd, pin) ? this.#codeInterlocked(group, KeyLayout.codeOf(value, group), bank) : on && this.#interlocked(pin, bank))) locked = true;
      // Against the requested value: both pins of an inner-bank lock in one value are rejected.
      if (this.innerBankLock && !this.overrides[1] && on && this.#innerLocked(pin, bank, value)) locked = true;
      if (!this.overrides[2] && this.#groupViolated(pin, bank, value)) groupBroken = true;
    }
    if (locked) return this.#rejectLocked();
    if (groupBroken) return false;
    if (this.guard.blocks(bank)) return false;
    return this.#put(bank, value === 0 ? { relays: 0, active: 0, held: 0 } : { ...this.#state(bank), relays: value });
  }

  #state(bank) { return { relays: this.values[bank], active: this.active[bank], held: this.held[bank] }; }

  outputValue(bank) { return this.values[bank] & ~this.waiting[bank]; }

  /** Switches what is due among the waiting relays. true = the status changed. */
  poll() {
    let changed = false;
    for (let b = 0; b < this.banks; b++) {
      if (!this.waiting[b]) continue;
      const keyed = this.guard.blocks(b);
      const { on, drop } = this.timing.due(b, this.waiting[b], { keyed, busy: keyed || Boolean(this.guard.transmits && this.guard.transmits(b)) });
      if (!(on | drop)) continue;
      this.waiting[b] &= ~(on | drop);
      if (drop) this.#forget(b, drop);
      changed = true;
    }
    return changed;
  }

  /** These relays are off for good; a virtual button that needs one of them is off as well (BankModel::without). */
  #forget(bank, pins) {
    this.active[bank] &= ~this.layout.buttonsUsing(bank, this.active[bank], pins);
    this.values[bank] &= ~pins;
    this.held[bank] &= this.values[bank] & this.layout.pinsOf(bank, this.active[bank]);
  }

  /** The board started again: relays that waited are lost (only what was on is restored), the rule overrides are off. */
  restarted() {
    for (let b = 0; b < this.banks; b++) {
      const lost = this.waiting[b];
      this.waiting[b] = 0;
      if (lost) this.#forget(b, lost);
    }
    this.overrides = [false, false, false];
    if (this.inputs) this.inputs.auto = (1 << this.inputs.radios) - 1;
  }

  #put(bank, s) {
    const before = this.outputValue(bank);
    this.waiting[bank] = this.timing.holdBack(bank, before, this.waiting[bank], s.relays & 0xFFFF);
    this.values[bank] = s.relays & 0xFFFF;
    this.timing.switched(bank, before, this.outputValue(bank));
    this.active[bank] = s.active & 0xFFFF;
    this.held[bank] = s.held & 0xFFFF;
    return true;
  }

  #rejectLocked() { this.lockDetected = true; return false; }

  /** The buttons go off, with the relays that were on only because of them and that no other button needs. */
  #release(bank, s, buttons) {
    s.active &= ~buttons;
    const released = s.held & ~this.layout.pinsOf(bank, s.active);
    s.relays &= ~released;
    s.held &= ~released;
  }

  /** The other relays of every group of `pins` go off; a virtual button that needs one of them goes off as a whole. */
  #displace(bank, s, pins) {
    if (this.overrides[2]) return;
    const displaced = this.groups.reduce((m, g) => (g.bank === bank && g.pins & pins ? m | g.pins : m), 0) & ~pins;
    if (!displaced) return;
    this.#release(bank, s, this.layout.buttonsUsing(bank, s.active, displaced));
    s.relays &= ~displaced;
  }

  /** The interlock compares BCD groups as whole codes. */
  #codeInterlocked(group, code, bank) {
    if (code === 0 || this.lockToBank === 0 || bank > this.lockToBank) return false;
    for (let b = 0; b <= this.lockToBank && b < this.banks; b++) {
      if (b === bank) continue;
      const other = KeyLayout.codeOf(this.values[b], group);
      if (this.layout.isBcd(b, group) ? other === code : other & code) return true;
    }
    return false;
  }

  /** BankModel::writeStatusJson: the interlock flag is reported once, then cleared. */
  statusJson() {
    const text = '{' + this.statusFields() + '}';
    this.lockDetected = false;
    return text;
  }

  statusFields() {
    const parts = this.values.map((_, b) => `"B${b}":${this.outputValue(b)},`).join('');
    const buttons = this.active.map((v, b) => (this.layout.hasButtons(b) ? `"V${b}":${v},` : '')).join('');
    const waiting = this.waiting.map((v, b) => (this.timing.mayWait(b) ? `"W${b}":${v},` : '')).join('');
    return `${parts}${buttons}${waiting}"LockStatus":${this.deviceLocked},"Interlock":${this.lockDetected}${this.#inputFields()}`;
  }

  #inputFields() {
    if (!this.inputs) return '';
    const banks = this.inputs.on.map((v, b) => `,"I${b}":${v}`).join('');
    return `${banks}${this.inputs.radios ? `,"Auto":${this.inputs.auto}` : ''}`;
  }

  /** Band data automatic of radio 1-4; false = rejected (no such radio). */
  setAuto(radio, on) {
    if (!this.inputs || !(radio >= 1 && radio <= this.inputs.radios)) return false;
    const mask = 1 << (radio - 1);
    this.inputs.auto = on ? this.inputs.auto | mask : this.inputs.auto & ~mask;
    return true;
  }

  #interlocked(pin, bank) {
    if (this.lockToBank !== 0 && bank <= this.lockToBank) {
      for (let b = 0; b <= this.lockToBank && b < this.banks; b++) if (bit(this.values[b], pin)) return true;
    }
    const others = this.slotLocks[bank][pin];
    for (let b = 0; others && b < this.banks; b++) {
      if (b !== bank && bit(others, b) && bit(this.values[b], pin)) return true;
    }
    return false;
  }

  #innerLocked(pin, bank, bankValue) {
    return this.innerLocks.some(l => l.bank === bank &&
      ((pin === l.pin1 && bit(bankValue, l.pin2)) || (pin === l.pin2 && bit(bankValue, l.pin1))));
  }

  #groupViolated(pin, bank, requested) {
    return this.groups.some(g => g.bank === bank && bit(g.pins, pin) && count(requested & g.pins) > 1);
  }
}

module.exports = { BankModel, PINS };
