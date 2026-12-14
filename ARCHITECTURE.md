# Downshift

```mermaid
flowchart LR
  App --> Control
  Control --> Setup
  Control --> ViewStore
  Control --> Palette
  Control -. types .-> Contract
  Setup -. types .-> Contract
  Server --> Contract
  Contract --> Configuration
  Contract --> State
  Server --> StockController
  Server --> Automatic
  Server --> QuotaSource
  QuotaSource --> Quota
  Quota --> QuotaSnapshot
  Automatic --> QuotaSnapshot
  StockController --> DispatchDecision
  StockController --> Reconciler
  StockController --> Journal
  Reconciler --> Journal
  Journal --> Configuration
```

## Priorities

Count non-merge touches through e9dd17f with
`git log --no-merges --format= --name-only`. Break ties by impact on a pending switch.

1. Backend tests (16) duplicate incomplete hosts in probe and integration checks.
2. Control (15) and setup (6) depend on the server entry for RPC types.
3. Server (14) duplicates the selection check around an asynchronous queue boundary.
4. Server repeats cancellation composition for initial and confirming quota reads.
5. Server repeats storage keys between reads and writes.

The policy ID module is small but used by both server and controller. The quota
source has one importing module and two call sites. It isolates host I/O from
normalization and window matching. Neither needs an additional layer.

## Evidence

All five added cases passed on the original code. Run npm test and npm run build
after each step. Count tracked text including the final unterminated line. Sort
local imports topologically including type references. The single oversized file
is the generated package-lock.json required intact by npm ci. The next largest
is the 429-line plan. Installation reported one critical audit finding and the
build reported SDK 0.6.216 versus host 0.6.255. Dependency changes are outside
this refactor.

| Step | Tests | Largest | Above 500 | Cycles |
|---|---:|---:|---:|---:|
| e9dd17f | 136 | 3252 | 1 | 0 |
| Share missing API cases between probe and integration tests | 137 | 3252 | 1 | 0 |
| Use matching storage keys for selection and automatic state | 138 | 3252 | 1 | 0 |
| Compose fresh quota cancellation signals in one place | 139 | 3252 | 1 | 0 |
| Check the current selection on both sides of the queue | 140 | 3252 | 1 | 0 |
| Move the existing RPC contract out of the server entry | 141 | 3252 | 1 | 0 |

## Modules

| Module | Responsibility | Direct imports including types |
|---|---|---|
| app.tsx | Register UI | @get-bb/plugin-sdk/app, control.tsx |
| control.tsx | Header and sidebar interactions | @get-bb/plugin-sdk/app, downshift.css, lib/client.ts, lib/contract.ts, lib/downshift-switch.tsx, lib/header-dock.ts, lib/palette.ts, lib/state.ts, lib/view-store.ts, react, react-dom, setup.tsx |
| downshift.css | Plugin styles | None |
| lib/automatic.ts | Automatic mode and recovery | lib/quota-snapshot.ts, node:crypto, zod |
| lib/client.ts | Retry identity and client errors | @get-bb/plugin-sdk/app |
| lib/configuration.ts | Profiles and selection validation | zod |
| lib/contract.ts | RPC schemas | @get-bb/plugin-sdk, lib/configuration.ts, lib/state.ts, zod |
| lib/dispatch-decision.ts | Dispatch decisions and hook | @get-bb/plugin-sdk, lib/configuration.ts, lib/journal.ts |
| lib/downshift-switch.tsx | Accessible toggle and glyphs | react |
| lib/header-dock.ts | DOM placement | None |
| lib/journal.ts | Durable switch and thread records | @get-bb/plugin-sdk, lib/configuration.ts, zod |
| lib/palette.ts | Saved appearance | lib/state.ts |
| lib/policy-id.ts | Selection digest | lib/configuration.ts, node:crypto |
| lib/quota-snapshot.ts | Window matching | None |
| lib/quota-source.ts | Host usage requests | @get-bb/plugin-sdk, lib/quota-snapshot.ts, lib/quota.ts |
| lib/quota.ts | Native usage normalization | lib/quota-snapshot.ts, node:crypto |
| lib/reconciler.ts | Queue and thread convergence | @get-bb/plugin-sdk, lib/configuration.ts, lib/journal.ts |
| lib/setup-draft.ts | Session drafts | None |
| lib/state.ts | State schemas and labels | lib/configuration.ts, zod |
| lib/stock-capability.ts | Host feature probe | @get-bb/plugin-sdk |
| lib/stock-controller.ts | Manual switching and reconciliation | lib/configuration.ts, lib/dispatch-decision.ts, lib/journal.ts, lib/policy-id.ts, lib/reconciler.ts, lib/state.ts |
| lib/view-store.ts | Sidebar snapshot | lib/client.ts, lib/palette.ts, lib/state.ts |
| server.ts | RPC registration and plugin lifecycle | @get-bb/plugin-sdk, lib/automatic.ts, lib/configuration.ts, lib/contract.ts, lib/dispatch-decision.ts, lib/journal.ts, lib/policy-id.ts, lib/quota-source.ts, lib/state.ts, lib/stock-capability.ts, lib/stock-controller.ts |
| setup.tsx | Catalog and model settings | @get-bb/plugin-sdk/app, lib/configuration.ts, lib/contract.ts, lib/setup-draft.ts, react |
| tests/automatic.test.ts | Offline automatic checks | lib/automatic.ts, lib/quota.ts, node:assert/strict, node:test |
| tests/backend.test.ts | Offline backend checks | @get-bb/plugin-sdk, @get-bb/plugin-sdk/testing, lib/configuration.ts, lib/journal.ts, lib/policy-id.ts, lib/stock-capability.ts, node:assert/strict, node:fs/promises, node:test, server.ts |
| tests/client.test.ts | Offline client checks | lib/client.ts, node:assert/strict, node:test |
| tests/dispatch-decision.test.ts | Offline dispatch-decision checks | @get-bb/plugin-sdk/testing, lib/dispatch-decision.ts, lib/journal.ts, node:assert/strict, node:test |
| tests/downshift-switch.test.ts | Offline downshift-switch checks | lib/downshift-switch.tsx, node:assert/strict, node:test, react, react-dom/server |
| tests/fake-bb.ts | Controlled host | @get-bb/plugin-sdk |
| tests/header-dock.test.ts | Offline header-dock checks | lib/header-dock.ts, node:assert/strict, node:test |
| tests/journal.test.ts | Offline journal checks | @get-bb/plugin-sdk/testing, lib/journal.ts, node:assert/strict, node:test |
| tests/manual-recovery.test.ts | Offline manual-recovery checks | @get-bb/plugin-sdk/testing, lib/configuration.ts, lib/journal.ts, lib/state.ts, node:assert/strict, node:test, server.ts |
| tests/palette.test.ts | Offline palette checks | lib/palette.ts, lib/state.ts, node:assert/strict, node:test |
| tests/quota-realtime.test.ts | Offline quota-realtime checks | @get-bb/plugin-sdk/testing, lib/journal.ts, node:assert/strict, node:test, server.ts |
| tests/reconciler.test.ts | Offline reconciler checks | @get-bb/plugin-sdk/testing, lib/journal.ts, lib/reconciler.ts, node:assert/strict, node:test, tests/fake-bb.ts |
| tests/setup-ui.test.ts | Offline setup-ui checks | lib/setup-draft.ts, lib/state.ts, node:assert/strict, node:test |
| tests/stock-controller.test.ts | Offline stock-controller checks | @get-bb/plugin-sdk/testing, lib/configuration.ts, lib/dispatch-decision.ts, lib/journal.ts, lib/stock-controller.ts, node:assert/strict, node:test, tests/fake-bb.ts |
| tests/universal-sdk.test.ts | Offline universal-sdk checks | @get-bb/plugin-sdk/testing, lib/configuration.ts, lib/journal.ts, lib/policy-id.ts, node:assert/strict, node:test, server.ts |
| tests/view-store.test.ts | Offline view-store checks | lib/palette.ts, lib/state.ts, lib/view-store.ts, node:assert/strict, node:test |

## Review against e9dd17f

The RPC declaration block is byte-identical to the original. The server retains
its named export and default entry. The UI now imports types from lib/contract.
Both selection checks remain in place, including the one after queuing. Each read
gets a fresh signal. Storage names and legacy fallback order are unchanged.
The final npm run check passed. No release or dependency change is included.
