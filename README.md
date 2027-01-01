# station-sim

**station-sim** is a pretend amateur-radio station that runs on one PC. It plays several relay boxes, a FlexRadio
transceiver and a small web service at the same time, so you can test station software such as
[SuperStationAutomation²](https://github.com/dm5xx/superstationautomation2) without any real hardware - and
without any risk of switching a real antenna while a radio is transmitting.

![The sim page with the simulated relay boxes](docs/img/sim-dc3.png)

---

## Contents

1. [Words you will meet](#words-you-will-meet)
2. [Start it in three steps](#start-it-in-three-steps)
3. [What the simulator plays](#what-the-simulator-plays)
4. [The sim page](#the-sim-page)
5. [Step by step: things you can try](#step-by-step-things-you-can-try)
6. [Reference](#reference) (full protocol, control API, use in tests)

---

## Words you will meet

| Word | What it means |
|---|---|
| **Simulator** | A program that behaves like a real device. Your software cannot tell the difference. |
| **Relay box / DC3 device** | A network box that switches relays (electric switches) for antennas, filters or amplifiers. The real ones run the *caesar* or *porcellus* firmware built on the DeviceClass3 library. |
| **Bank** | A row of 16 relays (pins 0 to 15) in one box. A bank is one number: pin 0 = 1, pin 1 = 2, pin 2 = 4, ... pin 15 = 32768; add the pins that are on. |
| **Group** | Pins that may never be on together. Switch one on and the others go off. |
| **PTT** (push to talk) | "I am transmitting now". While it is pressed a box refuses to switch. |
| **FlexRadio** | A radio that is controlled over the network (SmartSDR API, TCP port 4992). |
| **Port** | The "door number" a program listens on, e.g. `127.0.0.1:5901`. `127.0.0.1` means "this PC". |
| **HTTP / curl** | The way a browser asks for a page. `curl` does the same from a terminal. |
| **WebSocket** | A connection that stays open so the device can push changes at once. |

---

## Start it in three steps

You need [Node.js](https://nodejs.org/) version 22 or newer.

1. Open a terminal in the `station-sim` folder.
2. Install the helpers (only the first time):

   ```bash
   npm install
   ```

3. Start the station:

   ```bash
   npm run sim
   ```

   It prints where everything is:

   ```text
   station-sim (...\station-sim\sim.config.json)
     DC3  REMOTIUS   http://127.0.0.1:5901  ws://127.0.0.1:5901/xxws
     DC3  K9AY       http://127.0.0.1:5902  ws://127.0.0.1:5902/xxws
     DC3  RX10       http://127.0.0.1:5903  ws://127.0.0.1:5903/xxws
     DC3  WT32       http://127.0.0.1:5904  ws://127.0.0.1:5904/xxws
     DC3  OLI16      http://127.0.0.1:5905  ws://127.0.0.1:5905/xxws
     DC3  LOCKBOX    http://127.0.0.1:5906  ws://127.0.0.1:5906/xxws
     Flex 1          tcp 127.0.0.1:4992
     Web  test service  http://127.0.0.1:5910
     Sim page           http://127.0.0.1:5900
   ```

4. Open **http://127.0.0.1:5900** in your browser. Press `Ctrl+C` in the terminal to stop.

---

## What the simulator plays

| Part | Address | What it is good for |
|---|---|---|
| **REMOTIUS** | http://127.0.0.1:5901 | caesar box with 5 named banks (TX antenna, RX antenna, BPF, amplifier, aux), groups and a PTT input |
| **K9AY** | :5902 | porcellus box, 1 bank, a group of 7 antennas, PTT |
| **RX10** | :5903 | porcellus box, 2 banks, PTT configured but not connected |
| **WT32** | :5904 | caesar box, 2 banks, no rules: the simplest one to start with |
| **OLI16** | :5905 | porcellus box, 1 bank with two groups of 8 |
| **LOCKBOX** | :5906 | caesar box, 2 banks with interlock (the same pin may not be on in both banks), inner-bank lock and 2 PTTs |
| **Flex 1** | tcp :4992 | a FlexRadio with 2 slices (receivers) |
| **Test service** | http://127.0.0.1:5910 | a web server whose answers you choose: `/ok`, `/text`, `/slow`, `/fail`, `/down` |

Real relay boxes listen on port 59; the simulator gives every box its own port instead. You can change all of this
in `sim.config.json` (see [Reference](#reference)).

---

## The sim page

The page at http://127.0.0.1:5900 shows everything live. It has four tabs.

**DC3** - one card per relay box. Green keys are on. Click a key to switch that pin (the box's rules apply).
Above the banks:

- **online**: untick it and the box disappears from the network (programs get no answer).
- **delay ms**: every answer of the box is delayed by this many milliseconds (a slow network).
- **reject commands**: the box refuses every switching command (`{"Status": "Rejected"}`).
- **PTT 1 (B0)** ...: press or release the PTT input. It turns red while pressed.

![PTT of REMOTIUS pressed](docs/img/sim-dc3-ptt.png)

**Flex** - the radio: slices with frequency and mode, which slice transmits, a PTT button and the interlocks that
connected programs created.

![Flex tab](docs/img/sim-flex.png)

**Web service** - the answers of the test service. Add or edit a route (path, status, json / text, delay) and
see the last calls.

![Web service tab](docs/img/sim-web.png)

**Log** - every command a program sent (`<-`, blue) and every push the simulator sent back (`->`, green).

![Log tab](docs/img/sim-log.png)

---

## Step by step: things you can try

All answers below were recorded with the default `sim.config.json`. Use `curl` in a terminal (on Windows: Git Bash; the
quotes of the `-d '{...}'` examples are written for it) or type a GET address into the browser.

### Example 1: read and switch a relay box

```text
$ curl http://127.0.0.1:5901/Get/
{"B0":0,"B1":0,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}

$ curl http://127.0.0.1:5901/Set0/4          # bank 0 = 4 = only pin 2 ("Yagi 20m") on
{"B0":4,"B1":0,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}
```

Watch the sim page: the key *Yagi 20m* turns green at the same moment.

### Example 2: see a group at work

Pins 0 to 5 of REMOTIUS bank 0 form a group (only one antenna at a time).

```text
$ curl http://127.0.0.1:5901/set0/1/1        # pin 1 on: pin 2 goes off by itself
{"B0":2,"B1":0,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}

$ curl http://127.0.0.1:5901/Set0/3          # pins 0 and 1 together: not allowed
{"Status": "Rejected"}
```

### Example 3: lock the box

```text
$ curl http://127.0.0.1:5901/Lock
{"Lockingstatus": 1}
$ curl -i http://127.0.0.1:5901/Set0/1       # locked: HTTP 404, nothing switched
HTTP/1.1 404 Not Found
$ curl http://127.0.0.1:5901/UnLock
{"Lockingstatus": 0}
```

### Example 4: PTT blocks switching

1. On the sim page click **PTT 1 (B0)** of REMOTIUS (it turns red), or send
   `curl -X POST -d '{"ptt":{"index":0,"pressed":true}}' http://127.0.0.1:5900/api/dc3/REMOTIUS`.
2. Try to switch:

   ```text
   $ curl http://127.0.0.1:5901/Set0/1
   {"Status": "Rejected"}
   ```

3. Release the PTT (click again, or `"pressed":false`). Switching works again at once:

   ```text
   $ curl http://127.0.0.1:5901/Set0/1
   {"B0":1,"B1":8,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}
   ```

Every WebSocket client of the box gets `{ "IsPTT": 1,` ... `"B":0}` when the PTT is pressed and `{ "IsPTT": 0,` ...
1000 ms after it is released (see the Log tab).

### Example 5: two radios, one antenna (interlock)

LOCKBOX does not allow the same pin to be on in both banks:

```text
$ curl http://127.0.0.1:5906/Set0/1          # Radio 1 takes antenna 0
{"B0":1,"B1":0,"LockStatus":false,"Interlock":false}
$ curl http://127.0.0.1:5906/Set1/1          # Radio 2 wants antenna 0 too
{"Status": "Rejected"}
$ curl http://127.0.0.1:5906/Get/            # the refusal is reported once as Interlock
{"B0":1,"B1":0,"LockStatus":false,"Interlock":true}
```

![LOCKBOX on the sim page](docs/img/sim-dc3-lockbox.png)

### Example 6: talk over a WebSocket

Any WebSocket tool works. With Node.js (the `ws` package is installed by `npm install`):

```bash
node -e "const W=require('ws');const s=new W('ws://127.0.0.1:5901/xxws');s.on('message',m=>console.log('<-',m.toString()));s.on('open',()=>{s.send('G');s.send('S/1/2');setTimeout(()=>s.close(),500)})"
```

```text
<- {"B0":2,"B1":0,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}
<- {"B0":2,"B1":2,"B2":0,"B3":0,"B4":0,"LockStatus":false,"Interlock":false}
```

### Example 7: a box that is slow, refuses or is gone

```bash
curl -X POST -d '{"delayMs":2000}' http://127.0.0.1:5900/api/dc3/WT32   # every answer now takes 2 s
curl -X POST -d '{"reject":true}'  http://127.0.0.1:5900/api/dc3/WT32   # /Set0/1 -> {"Status": "Rejected"}
curl -X POST -d '{"online":false}' http://127.0.0.1:5900/api/dc3/K9AY   # K9AY no longer answers at all
```

Send the same with `0`, `false` or `true` to undo it. This is how you check that your software copes with problems.

### Example 8: the test web service

```text
$ curl http://127.0.0.1:5910/ok
{"ok":true,"temp":42,"state":"ready"}
$ curl http://127.0.0.1:5910/text
AMP READY
$ curl -w " [%{http_code}]" http://127.0.0.1:5910/fail
error [500]
```

Add your own answer, e.g. a fake amplifier that says "ready":

```text
$ curl -X POST -d '{"route":{"path":"/amp","spec":{"json":{"ready":true}}}}' http://127.0.0.1:5900/api/web
$ curl http://127.0.0.1:5910/amp
{"ready":true}
```

### Example 9: talk to the simulated FlexRadio

The radio speaks the SmartSDR text protocol on TCP port 4992. Every command starts with `C<number>|`; the answer
starts with `R<number>|0|` (0 = OK).

```text
V1.4.0.0                         <- greeting: version
H87365D74                        <- greeting: your handle (a random number)
C1|info
R1|0|model="FLEX-6600",chassis_serial="SIM-0001",callsign="SIM",name="FLEX-SIM"
C2|sub slice all
R2|0|
S87365D74|slice 0 in_use=1 RF_frequency=14.200000 mode=USB ...
C3|slice tune 0 7.074
S87365D74|slice 0 in_use=1 RF_frequency=7.074000 mode=USB ...
R3|0|
```

The Flex tab of the sim page shows the new frequency at once.

### Example 10: your own station

Copy `sim.config.json`, change names, ports, banks, labels or groups, and start it with

```bash
npm run sim -- --config my.json
```

---

# Reference

## Overview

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

## Start (details)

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
  `/ESPStatus` (`{"Dev":"Impero","ApiVersion":"1.2","BaseIPPort":"<host>:<port>"}`; platform fields are not
  simulated). Device config `apiVersion`: default `"1.2"` for kind caesar, `null` for kind porcellus = firmware
  before API 1.0: no `ApiVersion`, and `/ESPStatus` unlocks the device as in v1.
  Answers: status `{"B0":n,...,"LockStatus":b,"Interlock":b}`, `{"Status": "Rejected"}`, `{"Status": "OK"}`,
  `{"Lockingstatus": 1}`. While locked, `/Set..` is 404. Every reply carries the firmware's CORS headers.
- WebSocket `/xxws` (the requested subprotocol, e.g. `cors`, is echoed): `G`, `S/<b>/<v>`, `s/<b>/<p>/<0|1>`,
  `X`/`x` (PTT-gated), `L/<0|1>`, `R`, `C`. Every answer is a broadcast to all clients. At most 8 clients (503).
- PTT push: `{ "IsPTT": 1,\r\n"B":<bank>}` at press, `{ "IsPTT": 0,...}` 1000 ms after the last release.
  Switching is blocked only while pressed; banks without own PTT follow PTT 0.
- BCD groups and virtual buttons (API 1.1, device settings `bcd` and `virtual` as in the caesar settings.json):
  `/set`, `s` and `x` also take key 16-31 = virtual button 0-15 and `32 + 16 * group + code` = BCD code. Banks with
  virtual buttons report `"V<bank>":<mask of the buttons that are on>` after the `B` fields.
- Relays that go on later (API 1.2, device settings `outputRules` as in the caesar settings.json, only `pause` and `delay`;
  `autoOff`, `pulse` and the `follow` functions are ignored): such a relay is reported in `"W<bank>"` until it goes on,
  `"B<bank>"` is what is on. The change is pushed.
- Inputs and band data (API 1.2, device config `"inputs": {"on": [5, null], "radios": 2}`, not the settings.json format):
  `"I<n>"` per input bank (`null` = its chip does not answer), `"Auto"` with `/Auto<radio>/<0|1>` and `A/<radio>/<0|1>`.
  The inputs only show up in the status, they switch nothing. Without `inputs` the device answers as firmware without them.
- Numbers are strict (digits only, in range); invalid input switches nothing.
- The DeviceClass3 API contract (`contract/dc3-api.json`, API 1.2) is copied to `test/contract/` and played by
  `test/contract.test.js`. Update the copy with `node tools/sync-dc3-contract.js [path to DeviceClass3]`; never edit it.
- caesar devices also answer `GET /api/settings` (banks, titles, labels, groups, ...) and `GET /api/info`.

## Flex interlock model (SmartSDR API wiki `TCPIP-interlock.md`)

AMP interlocks start not ready and fall back after each transmission; ANT interlocks start ready and only the
client changes them. A PTT while any enabled interlock is not ready stays in `PTT_REQUESTED` (no RF) until all are
ready. Simulator assumptions (not in the wiki): `not_ready` during `TRANSMITTING` drops back to `PTT_REQUESTED`;
interlocks survive a client disconnect. Unknown commands are acknowledged `R<seq>|0|` and logged.

Discovery is off by default: on Windows a second program on UDP 4992 can disturb a running SmartSDR.

## Control API

`GET /api/state`; `POST /api/dc3/<name>` `{online, delayMs, reject, apiVersion, ptt:{index,pressed}, bank:{bank,value}, input:{bank,mask}}`;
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
