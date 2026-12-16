# station-sim

A simulated amateur-radio station on one PC, for testing [SuperStationAutomation²](https://github.com/dm5xx/superstationautomation2)
and other station software without real hardware:

- **DeviceClass3 / qro.cz controllers** (caesar, porcellus, WT32-ETH01): v1 HTTP API and WebSocket `/xxws`,
  PTT push, switching rules (groups, interlock, slot and inner-bank locks), optional UDP status beacon.
- **FlexRadio** (SmartSDR TCP API): `V`/`H` greeting, `info`, `sub slice all`, `sub radio all`, slice status,
  `slice tune`/`slice set`, `xmit`, `keepalive`/`ping`, Ethernet interlocks (`interlock create/ready/not_ready/...`),
  optional VITA-49 discovery broadcast.
- **HTTP test service** with freely configurable answers (status, JSON, text, delay, unreachable) that records
  every call.
- **Sim page** (caesar look) to watch and drive everything live.

Needs only Node.js ≥ 22.

## Start

```
npm install
npm run sim                       # sim.config.json
npm run sim -- --config my.json   # own station
```

As a child process (SSA² does this): `child_process.fork('src/cli.js', ['--config', file])`. The process sends
`{type:'ready', devices:[{name, port}], radios:[{id, port}], control}` (or `{type:'error', message}` and exits 1)
and stops when the parent disconnects.

Default addresses (all on 127.0.0.1, change them in `sim.config.json`):

| Part | Address | Notes |
|---|---|---|
| Sim page + control API | http://127.0.0.1:5900 | |
| REMOTIUS | :5901 | caesar, 5 banks, PTT on bank 0, labels |
| K9AY | :5902 | porcellus, 1 bank, 7-antenna group, PTT |
| RX10 | :5903 | porcellus, 2 banks, PTT configured but not connected |
| WT32 | :5904 | caesar, 2 banks, no PTT |
| OLI16 | :5905 | porcellus, 1 bank, two groups of 8 |
| LOCKBOX | :5906 | caesar, 2 banks, interlock (lockToBank 1), inner-bank lock, 2 PTTs |
| Flex 1 | tcp :4992 | 2 slices |
| Test service | http://127.0.0.1:5910 | `/ok`, `/text`, `/slow`, `/fail`, `/down` |

Real devices listen on port 59; the simulator uses one port per device instead.

## Device protocol (from the DeviceClass3 firmware, nothing invented)

Texts and rules come from DeviceClass3 `src/core/DeviceApi.cpp`, `BankModel.cpp`, `PttMonitor.cpp`,
`net/MongooseServer.cpp`:

- HTTP: `/Get/`, `/Set<bank>/<value>`, `/set<bank>/<pin>/<0|1>`, `/Lock`, `/UnLock`, `/Reset`, `/LIG/<rule>/<0|1>`,
  `/ESPStatus` (`{"Dev":"Impero","ApiVersion":"1.0","BaseIPPort":"<host>:<port>"}`; platform fields are not
  simulated). Device config `apiVersion`: default `"1.0"` for kind caesar, `null` for kind porcellus = firmware
  before API 1.0: no `ApiVersion`, and `/ESPStatus` unlocks the device as in v1.
  Answers: status `{"B0":n,...,"LockStatus":b,"Interlock":b}`, `{"Status": "Rejected"}`, `{"Status": "OK"}`,
  `{"Lockingstatus": 1}`. While locked, `/Set..` is 404. Every reply carries the firmware's CORS headers.
- WebSocket `/xxws` (the requested subprotocol, e.g. `cors`, is echoed): `G`, `S/<b>/<v>`, `s/<b>/<p>/<0|1>`,
  `X`/`x` (PTT-gated), `L/<0|1>`, `R`, `C`. Every answer is a broadcast to all clients. At most 8 clients (503).
- PTT push: `{ "IsPTT": 1,\r\n"B":<bank>}` at press, `{ "IsPTT": 0,...}` 1000 ms after the last release.
  Switching is blocked only while pressed; banks without own PTT follow PTT 0.
- Numbers are strict (digits only, in range); invalid input switches nothing.
- The DeviceClass3 API contract (`contract/dc3-api.json`, API 1.0) is copied to `test/contract/` and played by
  `test/contract.test.js`. Update the copy with `node tools/sync-dc3-contract.js [path to DeviceClass3]`; never edit it.
- caesar devices also answer `GET /api/settings` (banks, titles, labels, groups, ...) and `GET /api/info`.

## Flex interlock model (SmartSDR API wiki `TCPIP-interlock.md`)

AMP interlocks start not ready and fall back after each transmission; ANT interlocks start ready and only the
client changes them. A PTT while any enabled interlock is not ready stays in `PTT_REQUESTED` (no RF) until all are
ready. Simulator assumptions (not in the wiki): `not_ready` during `TRANSMITTING` drops back to `PTT_REQUESTED`;
interlocks survive a client disconnect. Unknown commands are acknowledged `R<seq>|0|` and logged.

Discovery is off by default: on Windows a second program on UDP 4992 can disturb a running SmartSDR.

## Control API

`GET /api/state`; `POST /api/dc3/<name>` `{online, delayMs, reject, apiVersion, ptt:{index,pressed}, bank:{bank,value}}`;
`POST /api/flex/<id>` `{online, ptt, txSlice, slice:{index,hz,mode}, removeInterlock}`;
`POST /api/web` `{online, route:{path,spec}, removeRoute, clearCalls}`; WebSocket `/live` pushes every change and
a protocol log.

## Use in tests (in process)

```js
const { startStation, loadConfig } = require('station-sim');
const station = await startStation(loadConfig(), { holdMs: 100, control: false });
station.dc3('REMOTIUS').setPtt(0, true);
station.flex(1).setPtt(true);
station.web.setRoute('/amp', { json: { ready: true } });
station.dc3('K9AY').received;   // every command the device got
await station.stop();
```

Set ports to `0` in a test config to get free ports (`device.port` holds the real one after start).

## Tests

`npm test` (node:test, real sockets on free ports; first checks that the contract copy is unedited).

## Credits and license

GPL-2.0-only (see LICENSE), as DeviceClass3. The Flex part is based on the flexsim of
[dm5xx/bumblebee](https://github.com/dm5xx/bumblebee) (`tools/flexsim`); the discovery packet layout follows
[dm5xx/flex_discovery](https://github.com/dm5xx/flex_discovery). Protocol facts: FlexRadio
[smartsdr-api-docs wiki](https://github.com/flexradio/smartsdr-api-docs/wiki).
