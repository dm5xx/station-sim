'use strict';
const dgram = require('node:dgram');

// VITA-49 discovery packet (SmartSDR wiki Discovery-protocol.md; header bits and field list as dm5xx/flex_discovery
// build_packet/make_payload, which SmartSDR accepts): ExtDataWithStreamId | ClassIdPresent | TSI=Other |
// TSF=SampleCount, stream 0x800, OUI 0x00001C2D, class 0x534CFFFF, 28-byte header, payload padded with 1-4 zeros.
const VITA_HEADER = ((0x3 << 28) | (0x1 << 27) | (0x3 << 22) | (0x1 << 20)) >>> 0;
const STREAM_ID = 0x800;
const FLEX_OUI = 0x00001C2D;
const CLASS_ID = 0x534CFFFF;

const clean = v => String(v ?? '').trim().replace(/ /g, '_');

function payload(radio) {
  const fields = [
    ['discovery_protocol_version', '3.0.0.2'], ['model', radio.model], ['serial', radio.serial],
    ['version', radio.version], ['nickname', radio.name], ['callsign', radio.callsign],
    ['ip', radio.host], ['port', radio.port], ['status', 'Available'],
  ];
  return fields.map(([k, v]) => `${k}=${clean(v)}`).join(' ');
}

function buildPacket(text, count) {
  const data = Buffer.concat([Buffer.from(text, 'ascii'), Buffer.alloc(4 - (text.length % 4))]);
  const header = Buffer.alloc(28);
  header.writeUInt32BE((VITA_HEADER | ((count & 0xF) << 16) | ((7 + data.length / 4) & 0xFFFF)) >>> 0, 0);
  header.writeUInt32BE(STREAM_ID, 4);
  header.writeUInt32BE(FLEX_OUI, 8);
  header.writeUInt32BE(CLASS_ID, 12);
  return Buffer.concat([header, data]);
}

/** Reads the payload string of a discovery packet (for tests and SSA² discovery). */
function parsePacket(buf) {
  if (buf.length < 28 || buf.readUInt32BE(4) !== STREAM_ID || buf.readUInt32BE(12) !== CLASS_ID) return null;
  const text = buf.subarray(28).toString('ascii').replace(/\0+$/, '');
  return Object.fromEntries(text.split(' ').map(kv => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
}

/**
 * Broadcasts the discovery packet of each radio once per second. Off by default: on Windows a second app on UDP
 * 4992 can disturb a running SmartSDR (~/knowledge proto/flexradio-smartsdr-api.md).
 */
class FlexDiscovery {
  constructor(radios, { address = '255.255.255.255', port = 4992, intervalMs = 1000 } = {}) {
    Object.assign(this, { radios, address, port, intervalMs, count: 0 });
  }

  start() {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('error', () => {});
    this.socket.bind(() => {
      this.socket.setBroadcast(true);
      this.timer = setInterval(() => this.#send(), this.intervalMs);
      this.#send();
    });
  }

  stop() {
    clearInterval(this.timer);
    if (this.socket) this.socket.close();
    this.socket = null;
  }

  #send() {
    for (const r of this.radios) {
      if (r.online) this.socket.send(buildPacket(payload(r), this.count++), this.port, this.address);
    }
  }
}

module.exports = { FlexDiscovery, buildPacket, parsePacket, payload };
