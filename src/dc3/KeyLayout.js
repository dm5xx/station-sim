'use strict';

const FIRST_BUTTON = 16;
const FIRST_BCD = 32;
const KEYS = 96;
const GROUPS = 4;

/**
 * Keys of a bank beyond its 16 relays, ported from DeviceClass3 src/core/KeyLayout.cpp (API 1.1). Key numbers of
 * /set, s and x: 0-15 relay, 16-31 virtual button, 32 + 16 * group + code = BCD code (group 0-3 = relays 0-3 .. 12-15).
 */
class KeyLayout {
  /**
   * @param {number} banks
   * @param {object[][]} bcd per bank [{group, title, codes: [[code, line1, line2]]}] (caesar settings "bcd")
   * @param {object[][]} virtual per bank [{label: [line1, line2], pins}] (caesar settings "virtual")
   */
  constructor(banks, bcd = [], virtual = []) {
    this.codes = Array.from({ length: banks }, (_, b) => {
      const masks = new Array(GROUPS).fill(0);
      for (const g of bcd[b] || []) masks[g.group] = g.codes.reduce((m, c) => m | (1 << c[0]), 0);
      return masks;
    });
    this.buttons = Array.from({ length: banks }, (_, b) => (virtual[b] || []).map(x => x.pins));
  }

  static groupMask(group) { return 0xF << (4 * group); }
  static codeOf(relays, group) { return (relays >> (4 * group)) & 0xF; }

  isBcd(bank, group) { return this.codes[bank][group] !== 0; }
  hasCode(bank, group, code) { return ((this.codes[bank][group] >> code) & 1) === 1; }
  bcdPins(bank) { return this.codes[bank].reduce((m, codes, g) => (codes ? m | KeyLayout.groupMask(g) : m), 0); }
  /** Every BCD group of `relays` shows 0 or a code that has a key. */
  codesValid(bank, relays) {
    return this.codes[bank].every((codes, g) => {
      const code = KeyLayout.codeOf(relays, g);
      return !codes || code === 0 || this.hasCode(bank, g, code);
    });
  }

  buttonPins(bank, button) { return this.buttons[bank][button] || 0; }
  hasButtons(bank) { return this.buttons[bank].length > 0; }
  /** Relays the virtual buttons of the mask need together. */
  pinsOf(bank, active) { return this.buttons[bank].reduce((m, pins, i) => ((active >> i) & 1 ? m | pins : m), 0); }
  /** Those of the virtual buttons `active` that use one of `pins`. */
  buttonsUsing(bank, active, pins) { return this.buttons[bank].reduce((m, own, i) => ((active >> i) & 1 && own & pins ? m | (1 << i) : m), 0); }
}

module.exports = { KeyLayout, FIRST_BUTTON, FIRST_BCD, KEYS };
