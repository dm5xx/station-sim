'use strict';

/** Firmware push texts (DeviceClass3 src/core/PttMonitor.cpp, v1 text with "\r\n"). */
const pttText = (on, bank) => `{ "IsPTT": ${on ? 1 : 0},\r\n"B":${bank}}`;

/**
 * Simulated PTT inputs of one device, event driven instead of polled (DeviceClass3 PttMonitor):
 * press -> {"IsPTT": 1,..} at once; release -> {"IsPTT": 0,..} holdMs after the last release (a new press inside
 * that time sends nothing). Switching is blocked only while the input is pressed (blocks() = current || pin read).
 * Banks without an own PTT follow PTT 0 (v1).
 */
class PttMonitor {
  /**
   * @param {{bank:number}[]} ptts in settings order (radio 1 = entry 0)
   * @param {{connected?:boolean, holdMs?:number, send:(text:string)=>void}} options connected=false: configured
   *   but no cable, the input never goes active (pull-up).
   */
  constructor(ptts, { connected = true, holdMs = 1000, send }) {
    this.connected = connected;
    this.holdMs = holdMs;
    this.send = send;
    this.ptts = ptts.map(p => ({ bank: p.bank, current: false, releasedByWatchdog: true, timer: null }));
  }

  /** @returns {boolean} false when the PTT does not exist or is not connected */
  set(index, pressed) {
    const ptt = this.ptts[index];
    if (!ptt || !this.connected) return false;
    if (ptt.current === pressed) return true;
    ptt.current = pressed;
    clearTimeout(ptt.timer);
    ptt.timer = null;
    if (pressed && ptt.releasedByWatchdog) {
      ptt.releasedByWatchdog = false;
      this.send(pttText(true, ptt.bank));
    }
    if (!pressed) {
      ptt.timer = setTimeout(() => {
        ptt.timer = null;
        if (!ptt.current && !ptt.releasedByWatchdog) {
          ptt.releasedByWatchdog = true;
          this.send(pttText(false, ptt.bank));
        }
      }, this.holdMs);
    }
    return true;
  }

  blocks(bank) {
    if (this.ptts.length === 0) return false;
    const ptt = this.ptts.find(p => p.bank === bank) || this.ptts[0];
    return ptt.current;
  }

  /** PttMonitor::transmits: pressed or inside the hold time. */
  transmits(bank) {
    const i = this.ptts.findIndex(p => p.bank === bank);
    return this.ptts.length > 0 && this.busy(i < 0 ? 0 : i);
  }

  /** v1 PTT1/PTT2 flags for the X/x commands. */
  active(index) { return !!this.ptts[index] && this.ptts[index].current; }

  /** Reported as transmitting (pressed or inside the hold time). */
  busy(index) { const p = this.ptts[index]; return !!p && !p.releasedByWatchdog; }

  stop() { this.ptts.forEach(p => clearTimeout(p.timer)); }
}

module.exports = { PttMonitor, pttText };
