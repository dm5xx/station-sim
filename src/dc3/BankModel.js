'use strict';

const PINS = 16;
const bit = (value, pin) => ((value >> pin) & 1) === 1;
const count = value => { let n = 0; for (let v = value; v; v &= v - 1) n++; return n; };

/**
 * Switching rules of a DeviceClass3 device, ported from DeviceClass3 src/core/BankModel.cpp (no own rules):
 * banks of 16 outputs, exclusive groups, interlock across banks 0..lockToBank, slot locks, inner-bank locks,
 * disabled pins and a transmit guard. Settings use the caesar settings.json format (web/index.html normalize()).
 */
class BankModel {
  /**
   * @param {object} settings caesar settings.json subset: banks, disabled[b], groups[b] (pin masks),
   *   slotLocks[b][p] (bank masks), lockToBank, innerBankLock, innerLocks [[bank, pin1, pin2]].
   * @param {{blocks(bank:number):boolean}} guard transmit guard (PttMonitor)
   */
  constructor(settings, guard) {
    this.banks = settings.banks;
    this.values = new Array(this.banks).fill(0);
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

  setPin(pin, bank, on) {
    if (bank >= this.banks || pin >= PINS) return false;
    if (on && bit(this.disabled[bank], pin)) return false;
    if (on && !this.overrides[0] && this.#interlocked(pin, bank)) { this.lockDetected = true; return false; }
    if (this.innerBankLock && !this.overrides[1] && on && this.#innerLocked(pin, bank, this.values[bank])) { this.lockDetected = true; return false; }
    if (this.guard.blocks(bank)) return false;
    let value = this.values[bank];
    if (!this.overrides[2]) {
      for (const g of this.groups) if (g.bank === bank && bit(g.pins, pin)) value &= ~g.pins;
    }
    this.values[bank] = (on ? value | (1 << pin) : value & ~(1 << pin)) & 0xFFFF;
    return true;
  }

  setValue(value, bank) {
    if (bank >= this.banks) return false;
    const changed = this.values[bank] ^ value;
    if (changed & value & this.disabled[bank]) return false;
    let locked = false, groupBroken = false;
    for (let pin = 0; pin < PINS; pin++) {
      if (!bit(changed, pin)) continue;
      const on = bit(value, pin);
      if (on && !this.overrides[0] && this.#interlocked(pin, bank)) locked = true;
      // Against the requested value: both pins of an inner-bank lock in one value are rejected.
      if (this.innerBankLock && !this.overrides[1] && on && this.#innerLocked(pin, bank, value)) locked = true;
      if (!this.overrides[2] && this.#groupViolated(pin, bank, value)) groupBroken = true;
    }
    if (locked) { this.lockDetected = true; return false; }
    if (groupBroken) return false;
    if (this.guard.blocks(bank)) return false;
    this.values[bank] = value & 0xFFFF;
    return true;
  }

  /** BankModel::writeStatusJson: the interlock flag is reported once, then cleared. */
  statusJson() {
    const text = '{' + this.statusFields() + '}';
    this.lockDetected = false;
    return text;
  }

  statusFields() {
    const parts = this.values.map((v, b) => `"B${b}":${v},`).join('');
    return `${parts}"LockStatus":${this.deviceLocked},"Interlock":${this.lockDetected}`;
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
