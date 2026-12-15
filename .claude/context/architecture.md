# Architecture

```
src/cli.js -> Station (src/Station.js: config validation, start/stop, snapshot)
  dc3/Dc3Device   http + ws(/xxws) server per device, delay/reject/online knobs, StatusBeacon (UDP, off by default)
    dc3/Dc3Protocol  DeviceApi.cpp texts (handleHttp/handleWs), pure
    dc3/BankModel    BankModel.cpp rules, pure
    dc3/PttMonitor   PttMonitor.cpp, event driven (setTimeout for the hold time)
  flex/FlexRadio      TCP server per radio, interlock state machine, keepalive
  flex/FlexDiscovery  VITA-49 packet build/parse + UDP broadcast (off by default)
  web/TestService     configurable HTTP answers, records calls
  control/ControlServer  sim page (public/index.html), REST /api/*, WS /live (change + log events)
```

- Each part is an EventEmitter with `change` (snapshot) and `log` ({dir, via, text}) events; ControlServer fans
  them out to /live.
- No persistence: state lives in memory; the config file is read once.
- Device settings use the caesar settings.json format (titles, labels[b][p]=[l1,l2], groups[b]=masks, slotLocks,
  lockToBank, innerBankLock, innerLocks [[bank,p1,p2]], ptts [{gpio,bank}]).

## Gotchas
- Default test reporter on Node 26 is not TAP: use `--test-reporter=tap` when grepping results.
- A missing public/index.html used to hang the request (stream error); the page is now read with readFile.
