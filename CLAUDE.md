# station-sim

Simulated station (DC3/qro.cz devices, FlexRadio, HTTP test service, sim page) for SuperStationAutomation² tests.
Phase 0 of `../superstationautomation2/.claude/context/plan-ssa2.md`. General rules: `~/.claude/CLAUDE.md`.
Facts and layout: `README.md` and `.claude/context/architecture.md` (read those, do not re-derive).

- Protocol texts only from DeviceClass3 sources (`../../DeviceClass3/src/core/DeviceApi.cpp`, `BankModel.cpp`,
  `PttMonitor.cpp`) and the SmartSDR wiki (`~/knowledge/sources/_ext/flexradio-smartsdr-api-docs-wiki`). Never invent.
  Assumptions where sources are silent are named in README ("Simulator assumptions").
- `npm test` must stay green; tests use port 0.
- Changing the in-process API (`src/index.js`) affects SSA² tests: bump the version and tag.
