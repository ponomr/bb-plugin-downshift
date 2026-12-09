---
title: Downshift on Stock BB - Plan
type: feat
date: 2026-12-09
topic: downshift-stock-bb
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Downshift on Stock BB - Plan

## Goal Capsule

- **Objective:** A user installs Downshift from the marketplace on a stock BB build and the switch works: while ON, every turn of the chosen provider runs on the Downshift profile, apart from re-sends of edited messages and compaction, which stock BB does not let plugins intercept, and OFF returns each thread to the profile it had before.
- **Means:** Replace the companion native service (`bb.execution-policy/v1`) with a plugin-only controller built on stock BB plugin APIs: the `message.dispatch` hook, queued-message rewriting, and the per-thread model override (KTD1–KTD3).
- **Product authority:** This plan owns Downshift's execution control and the docs that describe it. Model setup, automatic activation by quota, quota sources, the switch UI and the theme keep their current behavior and are not redesigned here.
- **Execution profile:** Prototype first (U1), then build bottom-up: platform floor, journal, hook decision, reconciler, controller, removal, docs. Code verification is `npm run check`, `npm test` and `npm run build`; product verification is a live pass on a stock BB 0.51.0 host (Verification Contract).
- **Stop conditions:** Stop and report to the owner before U2 if U1 shows that a rewritten queued message does not run on its rewritten profile, or that the plugin cannot find the message its own hold created. Stop and ask the owner if U1 shows that a pinned thread's turns always reach the hook with a different service tier, because KTD9 would then hold every turn.
- **Who finishes:** The implementing agent lands the work through a feature branch and a merged PR, then tags the next pre-release; the owner only toggles Downshift during the live pass if the agent cannot.

---

## Product Contract

### Summary

Downshift becomes a plugin that works on stock BB with no core patch. Before each turn of the chosen provider starts, the plugin checks it against the Downshift profile. If the turn would run on anything else, the plugin briefly holds it, rewrites its model, reasoning and service tier, and pins the Downshift model on the thread so later turns start without delay. Turning OFF puts every touched thread back on its pre-Downshift profile.

### Problem Frame

Downshift today only works on a BB build patched with `compatibility/bb-execution-policy.patch`: 43 files against one exact BB revision, plus host protocol 273. On stock BB the switch stays disabled and the plugin reports that it needs configuration. Every BB release means re-porting and re-applying the patch, every host must run the patched build, and the plugin cannot be offered as a normal marketplace install. The patch has not shipped upstream and there is no date for it.

Stock BB 0.51.0 (plugin SDK 0.6.216) already gives plugins the pieces needed to steer a turn's execution, so the core dependency is no longer necessary.

### Key Decisions

- **Enforce the profile on every turn of the provider, including explicit choices.** A model picked in the composer, a `--model` from an agent, or a message sent by another thread all run on the Downshift profile while ON; to use the main model, turn Downshift OFF. Governs R2, R3. (session-settled: user-directed — chosen over "respect explicit human choices, enforce only agents" and "respect any explicit choice": the switch must mean the expensive model does not run while ON.)
- **Hold, never fall back, when the profile cannot be applied.** If the Downshift profile cannot be applied to a turn, the message waits with a visible reason instead of running on the original model; BB's own "Send now" is the user's escape hatch. Governs R6, R7. (session-settled: user-approved — chosen over "run on the original model": a silent run on the expensive model defeats the purpose.)
- **Sticky thread override for fast turns.** The first turn of a thread under ON pays a short hold; the Downshift model is then pinned on the thread so later turns start without delay and the composer shows the model in use. Governs R4, R12. (session-settled: user-approved — chosen over "safe removal", which keeps the original model on the thread and holds every turn for 1–2 s: removal while ON leaving threads on the small model is visible and fixable by hand.)
- **OFF restores the profile from before ON, not manual picks made during ON.** Governs R8. (session-settled: user-directed — chosen over "restore the last manual choice made while ON": ON always ends where it started.)
- **One path: stock BB only.** The companion native integration is removed, not kept as an optional fast path. Two execution controllers with different guarantees would double the test and support surface for a build almost nobody runs. Governs R14, R15.
- **Restore pins the original model on the thread.** After OFF the composer must show the original model at once, and BB has no way to clear the pin without falling back to the last execution, which is the Downshift model. A thread that had no pinned model before ON ends up pinned. Governs R8.
- **Raise the minimum BB version to one that has every API this needs.** Older BB is unsupported rather than half-working. Governs R16.

### Requirements

**Execution control**

- R1. Downshift works on a stock BB install that meets the declared minimum version, with no patch, companion build, or host protocol change.
- R2. While ON, every turn that starts a new turn on a thread of the configured provider runs on the Downshift profile: model, reasoning level and service tier.
- R3. R2 applies regardless of where the turn came from: first message, follow-up, retry, queued message, scheduled message, system notice, or a message sent by another thread or agent, with or without an explicit model choice. Two BB paths do not pass the dispatch checkpoint and are not intercepted: the re-send of an edited message and compaction. They run as BB runs them; on a thread with the Downshift model pinned that is normally the Downshift model, but an edit that explicitly requests another model runs on that model.
- R4. When the plugin moves a thread to the Downshift profile it also pins the Downshift model and reasoning on the thread, so the composer shows them and later turns that already match start without an added hold.
- R5. A turn already running when Downshift turns ON or OFF finishes on its current profile; the change applies from the next new turn. Steering a running turn is not intercepted.
- R6. When the Downshift profile cannot be applied to a turn (host offline, the Downshift model missing from that host's catalog, or an error the plugin catches), the message stays in the queue with a reason that names Downshift and the cause. The plugin decides within BB's hook time limit and does the rewrite after deciding. If the hook itself crashes or times out, BB fails the send visibly and names the plugin; the turn does not run on the original model.
- R7. A held message is released once the profile can be applied, without user action. BB's "Send now" on a held message runs it as-is, bypassing Downshift.
- R8. OFF returns every thread Downshift touched to the profile it had immediately before Downshift first changed it in the most recent ON period: model and reasoning pinned on the thread, and service tier applied on that thread's first turn after OFF; if that turn would run on a different tier, it is held once and rewritten. Manual model changes made while ON are discarded. If a thread's record survives from an earlier ON period (OFF, then ON again before its first turn after OFF) and the thread was changed by hand while OFF, the record is refreshed to that hand-picked profile.
- R9. A thread that could not be restored at OFF time (host offline, catalog unavailable) is restored later, and no turn on it runs on the Downshift profile after OFF.
- R10. Threads of other providers and threads Downshift never touched are not changed.
- R11. Downshift's original-profile record survives plugin reload, BB restart and disable/enable, so an OFF after any of those still restores correctly.
- R18. The dispatch hook decides proceed at once for threads of other providers, threads Downshift never touched, and turns that already match the profile, using only in-memory or plugin-stored state with no host or catalog lookup. Any lookup that can block runs outside the hook, after it has decided. All plugin hooks run under BB's server-wide dispatch lock and Downshift's hook stays active after OFF, so a slow or failing hook would delay or break sends in every thread.

**Visibility**

- R12. While ON, the composer of a touched thread shows the Downshift model; after OFF it shows the restored original model once the thread is restored (R9).
- R13. If the plugin is disabled or uninstalled while ON, touched threads stay on the Downshift model and the user can change the model by hand; the switch description and README state this before the user removes the plugin.

**Packaging and docs**

- R14. The native integration is removed from the plugin: the runtime check for the native service, the compatibility patch, its apply script, its manifest, and the docs that describe them.
- R15. README and PLUGIN_OVERVIEW describe Downshift as working on stock BB, including the first-turn hold (R4), the hold-on-failure behavior and the "Send now" bypass (R6, R7), the paths Downshift cannot intercept (R3), and the removal behavior (R13).
- R16. The plugin declares the minimum BB and plugin SDK versions that provide every API it relies on, and on older BB it shows a clear unsupported state instead of a broken switch.
- R17. Model setup, automatic activation and its manual-OFF suppression, account and connection scoping, and quota reading behave as they do today; only the execution mechanism underneath them changes.

### Key Flows

- F1. Turning ON and the first turn on a thread
  - **Trigger:** Downshift is ON (manually or by automatic activation) and a turn is about to start on a thread of the configured provider whose profile differs from the Downshift profile.
  - **Steps:** The turn is held briefly; the plugin records the thread's original profile if it has none recorded; the held message is rewritten to the Downshift profile; the Downshift model is pinned on the thread; the message is released and runs.
  - **Outcome:** The turn runs on the Downshift profile and the composer shows the Downshift model.
  - **Covers:** R2, R3, R4, R12.
- F2. Later turns while ON
  - **Trigger:** A new turn on a thread already pinned to the Downshift profile.
  - **Steps:** The turn already matches and starts with no hold. If an explicit choice or a stale queued message makes it differ, F1's hold and rewrite apply again.
  - **Outcome:** No added delay in the common case; the profile is still enforced.
  - **Covers:** R2, R3, R4, R18.
- F3. Turning OFF
  - **Trigger:** The user turns Downshift OFF.
  - **Steps:** Each touched thread gets its original model and reasoning pinned back; Downshift keeps checking touched threads after OFF, and the first turn on each is held once and rewritten if its service tier, or its model and reasoning when not yet restored, differs from the original; threads that cannot be restored now are restored when possible, and their turns do not run on the Downshift profile meanwhile.
  - **Outcome:** Every touched thread is back on the profile it had before the most recent ON; a thread's original-profile record is cleared once its first turn after OFF has been released on the original profile.
  - **Covers:** R8, R9, R11, R12.
- F4. Profile cannot be applied
  - **Trigger:** A turn needs the Downshift profile but the thread's host is offline, lacks the Downshift model, or the plugin catches an error. If the hook itself crashes or times out, BB fails the send visibly instead (R6).
  - **Steps:** The message waits with a reason naming Downshift; Downshift retries on its own; the user can press "Send now" or turn Downshift OFF.
  - **Outcome:** No turn that passes the dispatch checkpoint runs silently on the expensive model while ON.
  - **Covers:** R6, R7.

### Acceptance Examples

- AE1. **Covers R3.** Given Downshift is ON, when a user picks the main model in a thread's composer and sends, then the turn runs on the Downshift model and the composer shows the Downshift model again.
- AE2. **Covers R3.** Given Downshift is ON, when an agent in another thread sends a message with `--model` set to the main model, then that turn runs on the Downshift profile.
- AE3. **Covers R6, R7.** Given Downshift is ON and a thread's host does not offer the Downshift model, when the user sends a message, then it stays queued with a Downshift reason; pressing "Send now" runs it on the requested model; turning OFF also releases it on the original profile.
- AE4. **Covers R8.** Given a thread on model M with reasoning high and tier fast before ON, and the user switched it to model N while ON, when Downshift turns OFF, then the thread shows model M with reasoning high, and its next turn runs on M, high, fast.
- AE5. **Covers R8, R10.** Given a thread created while ON with no prior history, when Downshift turns OFF, then the thread returns to the profile its first message asked for before Downshift rewrote it.
- AE6. **Covers R9.** Given a touched thread whose host is offline at OFF time, when the host reconnects, then the thread is restored, and a message sent before that does not run on the Downshift profile.
- AE7. **Covers R13.** Given Downshift is ON, when the plugin is uninstalled, then touched threads keep showing the Downshift model, and messages Downshift was holding are released by BB as they are: messages already rewritten run on the Downshift profile, and messages held because the profile could not be applied run on their requested model, as with "Send now".
- AE8. **Covers R5.** Given a turn is running on the main model, when Downshift turns ON and the user steers that turn, then the running turn continues on the main model and the next new turn runs on the Downshift profile.

### Success Criteria

- On a fresh stock BB install with only the plugin installed, toggling ON then sending a message runs it on the Downshift profile, and toggling OFF restores the original, with no setup step beyond model selection.
- While ON, in the common case only the first turn of each thread shows a hold; a later turn holds again only when it asks for a different profile (F2), and a turn that already matches pays no hold. After OFF, a touched thread's first turn may hold once (R8).

### Scope Boundaries

- Upstreaming the native execution-policy capability into BB is deferred and tracked as task DOWN-1 in the project's BB Tasks tracker, not part of this work.
- No change to which models can be chosen, how automatic activation decides, or how quota is read.
- No per-thread or per-message opt-out while ON, other than BB's "Send now" on a held message (R7) and an edited message's re-send that explicitly requests another model (R3); otherwise OFF is the only way back to the main model.
- No handling of other providers' threads, and no cross-provider Downshift.
- No interception of an edited message's re-send or of compaction: stock BB does not pass them through the dispatch checkpoint (R3).
- No uninstall-time cleanup: BB gives plugins no uninstall hook, so R13 documents the behavior instead.

**Considered and not built**

- Automatic migration of restore records left by the patched build: stock BB has no API to read them. The upgrade note asks users to turn Downshift OFF on the patched build first (KTD10). Revisit only if a user reports stranded threads after upgrading.
- A guaranteed single turn for a held group of queued messages: if regrouping after the rewrite fails, the messages run as separate turns, all on the Downshift profile (KTD4). Revisit if U1 or users show regrouping fails in normal use.
- Support for BB older than 0.51.0: only 0.51.0 was verified against source (KTD8). Lowering the floor needs a source check of the older release.

### Dependencies / Assumptions

- Stock BB 0.51.0 provides: the `message.dispatch` hook with `proceed`/`wait`/`reject` and `recheck`; listing and rewriting queued messages through `bb.sdk.threads.queuedMessages` with optimistic concurrency; per-thread model and reasoning override through `bb.sdk.threads.update`; and an execution order where the thread override beats the last execution. Verified against the BB 0.51.0 source; not yet exercised end to end.
- BB has no per-thread service-tier setting, so service tier is enforced on the held message only and follows the last execution afterwards.
- "Send now" bypasses every plugin hold; this is BB behavior Downshift relies on as the escape hatch, not something it implements.
- Messages a disabled or uninstalled plugin was holding are released by BB's periodic sweep.

### Outstanding Questions

**Deferred to Implementation**

- Does the hold-rewrite-release cycle work end to end on stock BB, including the inline row found through `message.queued` and a held group? U1 answers this before anything else is built; the Goal Capsule stop conditions apply.
- Does a turn on a thread with the Downshift model pinned reach the hook already matching, including the service tier the composer sends? U1 measures this. If the composer always sends its own tier, every turn holds under KTD9, and the owner chooses between that and treating a tier-only difference as matching.

### Sources / Research

- `server.ts`, `lib/native-contract.ts`: the current dependency on `bb.experimental_executionPolicies` and the native controller contract.
- `compatibility/NATIVE-INTEGRATION.md`, `compatibility/UPSTREAM-DEPENDENCY.md`, `compatibility/bb-execution-policy.patch`: what the native service guarantees today.
- BB 0.51.0 source, `packages/plugin-sdk/src/backend-contract.ts`: `message.dispatch` hook context and decisions, `recheck`, `message.queued` event and its `waitingOn` filter, `onDispose`, `storage.kv`.
- BB 0.51.0 source, `packages/sdk/src/areas/threads.ts` and `packages/server-contract/src/api/threads.ts`: `queuedMessages.list`/`update`/`setGroupBoundary`, `queue.list`, `threads.update`, `defaultExecutionOptions`.
- BB 0.51.0 source, `apps/server/src/services/threads/thread-execution-plan.ts`, `thread-execution-override.ts`, `dispatch-attempt.ts`: execution precedence, override validation and its 503 `model_catalog_unavailable`, the "Send now" bypass, and how `requestedExecution` is built from the payload with the thread as default.
- BB 0.51.0 source, `packages/db/src/data/queued-thread-messages.ts`: a single-row execution change must still match its group (`executionFitsQueuedMessageGroup`); `setGroupBoundary` groups a queue prefix only when every member matches.
- BB 0.51.0 source, `packages/plugin-sdk/src/testing/fake-plugin-host.ts`: the fake host exposes the registered hook handler and counts `recheck` calls.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **A stock controller with the existing controller shape.** A new plugin-side controller exposes `status`, `set`, `subscribe` and `release`, so `AutomaticDownshift`, the RPCs and the UI keep working unchanged (R17). `set` becomes asynchronous because it must persist the switch before acting; `server.ts` already runs it inside its serialized async queue and `AutomaticDownshift` already awaits it. Generation CAS and request-ID deduplication keep their current meaning, and a CAS mismatch keeps the `execution_policy_conflict` error code that `server.ts` maps to a `conflict` refusal.
- KTD2. **The hook only decides; it never looks anything up.** The `message.dispatch` handler reads an in-memory snapshot of the switch and the per-thread journal and returns `proceed` or `wait` per the decision table in High-Level Technical Design (R18). It never returns `reject`, because a rejection drops the user's message. Every thrown error inside the handler is caught and turned into `wait` with a Downshift reason, so only a real crash or BB's 10 s timeout reaches BB's fail-visible path (R6). Each `wait` carries a `recheckAt` about 30 s out, so BB re-runs the decision even if the plugin's own retry stalls (R7). The handler is registered once at plugin start and reads whichever controller is current, because BB allows one handler per hook per plugin and the controller is replaced on reconfiguration. R18's "threads Downshift never touched" proceed at once only while OFF; while ON, a turn of the configured provider that does not match the Downshift profile waits even on a thread Downshift has never touched, because that hold is how F1 starts.
- KTD3. **Rewrite after the hold, not inside it.** BB marks a drained row as claimed while the hook runs and refuses edits to it, so rewriting happens after `wait` returns. A reconciler picks up held rows from `message.queued` events filtered to `waitingOn.kind === "plugin"` and this plugin's ID, and from a workspace sweep through `bb.sdk.threads.queue.list` at start, after each plugin retry tick, and on reconnect. For each thread it runs one serialized pass:
  1. Record the original profile if none is recorded for this ON period (KTD5), writing the journal before any BB change.
  2. Pin the target model and reasoning with `bb.sdk.threads.update`.
  3. Rewrite each held row's model, reasoning and service tier with `queuedMessages.update` and its `expectedUpdatedAt`.
  4. Call `bb.experimental_hooks.recheck("message.dispatch")`, after which the hook sees a match and proceeds. BB's recheck walk skips a thread this plugin re-queued less than 1 s ago (`isPluginDispatchRequeuedRecently` in `dispatch-hooks.ts`), so the reconciler calls `recheck` no earlier than about 1.2 s after the triggering `message.queued` event. It then re-lists the thread's queue and calls `recheck` again, about 1.2 s apart and up to three times, while the row is still held by Downshift. After that, the `recheckAt` and backoff path takes over.

  BB copies an explicit user model into the thread override only after the dispatch checkpoint, and it copies it from the rewritten row (`thread-send.ts`, `recoverThreadModelOverride`). So a composer pick of the main model does not undo the pin.
- KTD4. **Groups are split, rewritten and regrouped.** BB refuses a single-row execution change that no longer matches the row's group. The reconciler splits the held group at its head with `setGroupBoundary`, rewrites each row, then restores the original grouping with `setGroupBoundary` over the same prefix. If regrouping is refused, the rows stay separate and run as separate turns, all on the target profile. (session-settled: user-approved — chosen over leaving a mismatched group held: every message still runs on the Downshift profile, at the cost of one turn per message in a rare case.)
- KTD5. **The original profile comes from the thread, not from the held message.** For a thread that has run before, the reconciler reads `bb.sdk.threads.defaultExecutionOptions` before it pins anything. That value is the thread's own model, reasoning and service tier without the held message's explicit pick. For a thread whose first turn is the held one, the held row's own execution is the original (AE5). When a record survives from an earlier ON period, the reconciler re-reads the thread's model and reasoning and replaces those two fields if the thread was changed by hand while OFF (R8). It keeps the recorded service tier. BB has no per-thread tier, so the tier `defaultExecutionOptions` returns is the last execution's tier, which is still the Downshift tier when no turn has run since OFF. (session-settled: user-approved — chosen over recording the held message's execution for every thread: an explicit pick is not the thread's original.)
- KTD6. **A durable journal in plugin KV storage.** One key holds the switch: enabled, generation, configuration ID, and the last results by request ID for deduplication. One key per touched thread holds its original profile, the generation of the ON period that recorded it, and its stage (`pinned`, `restorePending`, `awaitingFirstTurn`; see the state diagram). The journal is written before each BB-side effect, so a reload between the two repeats an idempotent step instead of losing the original (R11). On start the journal loads into memory; until it has loaded, the hook holds turns of the configured provider with a "Downshift is starting" reason and proceeds for everything else.
- KTD7. **OFF commits first, then restores in the background.** `set({enabled:false})` persists the switch and bumps the generation, which immediately makes the hook target each touched thread's original profile. The controller then pins each thread's original model and reasoning back with `threads.update` and moves its stage to `awaitingFirstTurn`. Threads that fail with 503 `model_catalog_unavailable` or an offline host stay `restorePending` and are retried with backoff and on reconnect (R9). The phase reads `disabling` while any thread is `restorePending` and `off` after that. When the hook lets a matching turn through on an `awaitingFirstTurn` thread, it drops the record from memory and deletes it from KV asynchronously (F3).
- KTD8. **Minimum BB 0.51.0 and SDK 0.6.216, checked at runtime.** `package.json` declares those engines and moves the dev dependency to SDK 0.6.216. At start the plugin checks that `bb.experimental_hooks.on`, `recheck`, the `message.queued` event, `queuedMessages.update`, `setGroupBoundary` and `defaultExecutionOptions` exist. If any is missing, it reports the unsupported state through `bb.status.needsConfiguration` with "Downshift requires BB 0.51.0 or newer", and the switch is unavailable (R16). (session-settled: user-approved — chosen over searching older releases for a lower floor: 0.51.0 is the only release verified against source.)
- KTD9. **A service-tier difference alone still holds the turn.** A pinned thread whose turn arrives with another tier is held and rewritten like any other mismatch (R2). One exception keeps this from looping. BB replaces the requested tier with `default` when the `allowFastServiceTier` app setting is off, and it reconciles a tier the provider does not support (`thread-execution-plan.ts`). So a row the reconciler has already rewritten proceeds when model and reasoning match, whatever tier BB resolved. The hook knows which rows it rewrote from the in-memory set of queued-message IDs the reconciler records. U1 measures whether the composer makes this the common case. (session-settled: user-approved — chosen over treating a tier-only difference as matching: the profile is enforced in full, and the owner decides again if U1 shows every turn would hold.)
- KTD10. **No migration from the native integration.** Restore records kept by the patched build are not readable on stock BB. The upgrade note tells users to turn Downshift OFF on the patched build and wait for restoration before upgrading. (session-settled: user-approved — chosen over a one-time migration: there is no stock API to read native records.)
- KTD11. **ON takes effect at once; `enabling` is never reported.** The stock controller goes straight from `off` to `on`, because enforcement happens per turn rather than by preparing threads in advance. `disabling` stays meaningful (KTD7). The state fields map as follows:
  - `eligible`: touched threads.
  - `ready`: touched threads that have the target pinned.
  - `pending`: held messages being rewritten.
  - `unavailable`: held messages or threads blocked by host or catalog, with the cause.
  - `conflicts`: always empty.

  (session-settled: user-approved — chosen over keeping a waiting phase: there is nothing to wait for before the first turn.)
- KTD12. **BB errors map to visible hold reasons.** Every reason names Downshift (R6).
  - 503 `model_catalog_unavailable` or an offline host: "Downshift is waiting for this thread's host".
  - 400 "not available in this thread's … catalog": "Downshift model `<model>` is not offered on this host".
  - 404: the row is gone, so drop it.
  - 409: BB returns code `invalid_request` for every queued-message conflict (`routes/threads/actions.ts`), so the plugin tells them apart by the message text:
    - "changed since editing began" (stale): re-list and retry at once.
    - "already being sent" (claimed): retry after the next recheck.
    - "grouped with messages that use different execution options" (group mismatch): run the KTD4 split.
    - Any other 409: re-list and retry with backoff.
  - Any other error: "Downshift could not apply its profile: `<message>`", truncated, then retried with backoff.

  Reasons are set by re-holding: the next recheck's `wait` carries the latest reason the reconciler stored for that thread.
- KTD13. **The configuration wire field is renamed.** `economy_configuration` and `economy_configure` return `executionSupported` instead of `nativeAvailable`. `server.ts` and `setup.tsx` ship in one bundle, so no older client reads the new server.

### High-Level Technical Design

Hold, rewrite and release for one thread while ON:

```mermaid
sequenceDiagram
  participant BB as BB dispatch
  participant H as Downshift hook
  participant R as Reconciler
  participant J as Journal (KV)
  BB->>H: message.dispatch (requestedExecution)
  H-->>BB: wait (reason, recheckAt)
  BB-->>R: message.queued (waitingOn = Downshift)
  R->>BB: defaultExecutionOptions (first time only)
  R->>J: write original + stage pinned
  R->>BB: threads.update (pin Downshift model, reasoning)
  R->>BB: queuedMessages.update (model, reasoning, tier; CAS)
  R->>BB: recheck(message.dispatch)
  BB->>H: message.dispatch (now matching)
  H-->>BB: proceed
```

Hook decision table (KTD2). Rows are checked top to bottom; the first match wins.

| Condition | Decision |
|---|---|
| Thread's provider is not the configured provider, or no configuration | proceed |
| Attempt is `join-turn` (steering a running turn, R5) | proceed |
| Journal not yet loaded | wait: "Downshift is starting" |
| Switch ON and requested model, reasoning and tier equal the Downshift profile | proceed |
| Switch ON, the row was already rewritten by the reconciler, and model and reasoning equal the profile | proceed (BB-resolved tier, KTD9) |
| Switch ON | wait: reason from the reconciler, or "Downshift is switching this thread to `<model>`" |
| Switch OFF and thread has no record | proceed |
| Switch OFF, stage `awaitingFirstTurn`, and the requested tier equals the recorded original tier | proceed and drop the record (model and reasoning are already restored, so a pick made after OFF stands, F3) |
| Switch OFF, stage `pinned` or `restorePending`, and requested model, reasoning and tier equal the recorded original | proceed |
| Switch OFF and thread has a record | wait: "Downshift is restoring this thread's original model" (on `awaitingFirstTurn` the rewrite changes only the tier) |

Per-thread record lifecycle (KTD6, KTD7):

```mermaid
stateDiagram-v2
  [*] --> pinned: first held turn while ON\n(original recorded, Downshift pinned)
  pinned --> restorePending: OFF
  restorePending --> awaitingFirstTurn: original model pinned back
  restorePending --> pinned: ON again before restore
  awaitingFirstTurn --> [*]: first turn proceeds on the original
  awaitingFirstTurn --> pinned: ON again (record refreshed if changed by hand, R8)
```

### Implementation Constraints

- Only public SDK imports; the existing `experimental_scanPublicSdkOnly` test keeps enforcing this.
- No reads of the host, catalog or KV inside the hook handler (R18, KTD2).
- Reconciler passes are serialized per thread, so two events for the same thread never race their CAS writes.

---

## Implementation Units

### U1. Prototype the cycle on stock BB 0.51.0

- **Goal:** Prove the KTD3 cycle and measure the composer's tier behavior before the real controller is built.
- **Requirements:** R2, R3, R4, R18; answers both Deferred to Implementation questions.
- **Dependencies:** none.
- **Files:** a throwaway plugin under the thread's scratch storage, outside the repo; nothing in the repo changes.
- **Approach:**
  1. Install a minimal plugin on the local BB 0.51.0 host that holds turns of one provider, rewrites them to a cheap model through `message.queued`, pins it and calls recheck.
  2. Send six cases. First, an inline message. Second, a queued follow-up that drains after a turn ends; time the gap between the requeue and the release. Third, a queued group of two. Fourth, a message from another thread with an explicit model. Fifth, the first message of a brand-new thread. Sixth, a restore: pin the original back, then send a turn with a different tier.
  3. On a pinned thread, send several composer turns and log `requestedExecution` and `executionSources` at the hook.
  4. Record what ran (model, reasoning, tier) for each case, then uninstall the prototype.
- **Execution note:** Use the cheapest model the host offers; a dozen short turns is enough. Apply the Goal Capsule stop conditions to the results.
- **Test expectation:** none -- a spike whose output is observations, not shipped code.
- **Verification:** For each of the four cases the observations show which profile actually ran and whether the pinned thread's turns arrive matching. They are written into the PR description and resolve both Deferred to Implementation questions.

### U2. Platform floor and capability probe

- **Goal:** Declare the BB 0.51.0 floor and show a clear unsupported state on older BB (R1, R16).
- **Requirements:** R1, R16; KTD8.
- **Dependencies:** U1.
- **Files:** `package.json`, `package-lock.json`, `lib/stock-capability.ts` (new), `lib/state.ts`, `tests/backend.test.ts`.
- **Approach:**
  1. Set the engines to `bb >=0.51.0` and `bbPluginSdk >=0.6.216`, and the dev dependency to SDK 0.6.216.
  2. Add a probe that returns the list of missing APIs.
  3. Replace the native default message in `unavailableDownshift` with the stock wording.
- **Patterns to follow:** the current `nativeCapability` probe shape in `lib/native-contract.ts`, without the protocol handshake.
- **Test scenarios:**
  - A host with every API reports supported.
  - A host missing `experimental_hooks` reports unsupported, calls `needsConfiguration` with "requires BB 0.51.0 or newer", and `economy_set` refuses with `conflict`.
  - A host missing only `queuedMessages.update` or `setGroupBoundary` is also unsupported.
- **Verification:** The plugin loads on the fake host with and without the APIs and shows the matching state.

### U3. Durable journal

- **Goal:** Store the switch and per-thread original profiles so every restore survives reload and restart (R8, R11).
- **Requirements:** R8, R11; KTD6, KTD10.
- **Dependencies:** U2.
- **Files:** `lib/journal.ts` (new), `tests/journal.test.ts` (new).
- **Approach:** Validate stored values with zod and treat unparsable entries as absent; corrupt data must never block a send. Load everything under the journal prefix into memory once. Write per key, with memory updated only after the KV write resolves. Use KV key names that cannot collide with `configuration-v1` or the `automatic-v*` keys.
- **Patterns to follow:** the `configuration-v1` load-and-parse in `server.ts`.
- **Test scenarios:**
  - A thread record written then reloaded from KV returns the same original profile, generation and stage.
  - A corrupt thread entry loads as absent and the rest of the journal still loads.
  - A switch write with a repeated request ID returns the stored result without bumping the generation.
  - A record's stage moving through `pinned`, `restorePending`, `awaitingFirstTurn` and deletion leaves no key behind.
- **Verification:** The journal tests pass, and a reload in the fake host keeps every record.

### U4. Dispatch hook decision

- **Goal:** Register the `message.dispatch` handler that decides from memory only (R18).
- **Requirements:** R2, R3, R5, R6, R9, R10, R18; KTD2, KTD9.
- **Dependencies:** U3.
- **Files:** `lib/dispatch-decision.ts` (new, a pure function), `server.ts` (registration), `tests/dispatch-decision.test.ts` (new).
- **Approach:** Implement the decision table in High-Level Technical Design as a pure function of the hook context, the switch snapshot and the thread's record. The handler wraps it with the KTD2 catch-all and `recheckAt`, and keeps a per-thread "latest reason" map that the reconciler fills.
- **Test scenarios:**
  - Covers R10. A thread of another provider proceeds whether the switch is ON or OFF.
  - While ON, a turn matching the Downshift model, reasoning and tier proceeds with no recorded side effect.
  - Covers AE1. While ON, a composer turn with an explicit main model waits with a reason naming Downshift.
  - Covers AE2. While ON, a turn from another thread with an explicit model waits.
  - While ON, a turn that differs only in service tier waits (KTD9).
  - While ON, a row the reconciler already rewrote proceeds when model and reasoning match but BB resolved the tier to `default` (fast tiers disabled).
  - Covers AE8. A `join-turn` attempt proceeds while ON.
  - Before the journal loads, a turn of the configured provider waits with "Downshift is starting" and a turn of another provider proceeds.
  - While OFF, a thread with no record proceeds.
  - While OFF, a `restorePending` thread whose turn requests the Downshift model waits (R9).
  - While OFF, an `awaitingFirstTurn` thread whose turn matches its original proceeds and its record is dropped.
  - While OFF, an `awaitingFirstTurn` thread whose turn explicitly picks a third model with the original tier proceeds and its record is dropped (F3).
  - While OFF, an `awaitingFirstTurn` thread whose turn arrives with a different tier waits.
  - A decision function that throws produces `wait` with a Downshift reason, never an exception.
- **Verification:** Every decision-table row has a passing case, and the handler never awaits.

### U5. Reconciler: rewrite, pin and release

- **Goal:** Turn held rows into matching ones and release them without user action (R4, R6, R7).
- **Requirements:** R2, R3, R4, R6, R7, R8, R9, R12; KTD3, KTD4, KTD5, KTD12.
- **Dependencies:** U4.
- **Files:** `lib/reconciler.ts` (new), `tests/reconciler.test.ts` (new).
- **Approach:**
  1. Subscribe to `message.queued` and keep only rows held by this plugin.
  2. Run the KTD3 pass, serialized per thread.
  3. Choose the target: the Downshift profile while ON, or the recorded original while OFF.
  4. Read originals per KTD5.
  5. Handle errors per KTD12 and record the reason for the hook.
  6. Schedule backoff retries (capped, for example at 60 s) that re-run the sweep, and stop them on `release`.
- **Execution note:** Write the group-split scenario first; it is the path U1 is least likely to have covered fully.
- **Test scenarios:**
  - Covers F1. A `message.queued` event for an inline hold records the original from `defaultExecutionOptions`, pins the Downshift model, rewrites the row and calls `recheck` no earlier than about 1.2 s after the event.
  - The first `recheck` leaves the row held because BB paced it. The re-list finds the row still held, and the second `recheck` releases it.
  - The fixtures return BB's real conflict shape: 409 `invalid_request` with the stale, claimed and group-mismatch message texts.
  - Covers AE5. A thread with no prior turn records the held row's own execution as original.
  - An event for a row held by another plugin is ignored.
  - A held group of two whose first rewrite returns 409 `invalid_execution_options` is split, both rows are rewritten, and the group is restored with `setGroupBoundary`.
  - When regrouping is refused, both rows stay rewritten and released.
  - Covers AE3. `threads.update` returning 400 "not available" leaves the row held, stores a "not offered on this host" reason, and a later success releases it.
  - A 503 `model_catalog_unavailable` stores the host-waiting reason and retries after backoff.
  - A 409 with "changed since editing began" on `queuedMessages.update` re-lists and succeeds on the second attempt.
  - A 404 drops the row without error.
  - On start, a sweep through `queue.list` finds a row held from before the reload and processes it.
  - A record surviving from an earlier ON period, on a thread changed by hand while OFF, has its model and reasoning refreshed before pinning (R8).
  - ON, OFF, then ON again with no turn in between, then OFF: the recorded original tier survives even though `defaultExecutionOptions` returns the Downshift tier.
- **Verification:** The fake host shows rewritten rows, the pinned override, and `recheck` counts matching the scenarios.

### U6. Stock controller and server wiring

- **Goal:** Replace the native controller with the stock one while keeping RPCs, automatic activation and the UI unchanged (R17).
- **Requirements:** R5, R8, R9, R11, R12, R13, R17; KTD1, KTD7, KTD11, KTD13.
- **Dependencies:** U5.
- **Files:**
  - Code: `lib/stock-controller.ts` (new), `server.ts`, `lib/automatic.ts` (the error-message wording only), `setup.tsx`, `control.tsx` (the `enabling` label stays but is unused).
  - Tests: `tests/backend.test.ts`, `tests/universal-sdk.test.ts`, `tests/stock-controller.test.ts` (new).
- **Approach:**
  1. Implement `status`, `set`, `subscribe` and `release` over the journal and reconciler, per KTD1, KTD7 and KTD11.
  2. In `server.ts`, drop `nativeCapability` and build the stock controller after the capability probe passes. Await `set`. Register the hook once (KTD2).
  3. Keep the `phase !== 'off'` guard on reconfiguration.
  4. On `release`, stop timers and subscriptions but leave the journal in place.
  5. Rename the configuration field per KTD13.
- **Patterns to follow:** the existing `register`/`release` lifecycle and `serialize` queue in `server.ts`.
- **Test scenarios:**
  - `set({enabled:true, expectedGeneration:0})` moves the phase from `off` to `on` and bumps the generation; a repeated request ID returns the same state.
  - `set` with a stale generation refuses with `conflict`.
  - Covers AE4. OFF on a thread recorded with M, high and fast that was switched to N while ON pins M and high back. The next turn arrives with M, high and the Downshift tier. It waits, its tier is rewritten to fast, and it then proceeds on M, high and fast and clears the record.
  - Covers AE6. OFF while `threads.update` returns 503 reports `disabling` with the thread under `unavailable`. A turn on it requesting the Downshift model waits. After the retry succeeds, the phase becomes `off`.
  - Reconfiguration while `disabling` is refused with the existing message.
  - Covers R11. ON, plugin reload, then OFF restores the thread recorded before the reload.
  - Automatic activation through `AutomaticDownshift` turns the stock controller ON, and a manual OFF suppresses it, as in the current `universal-sdk` scenarios.
  - Dispose during a reconciler pass leaves no timer running and keeps the journal.
- **Verification:** The existing automatic and quota tests pass unchanged apart from the fixture swap, and the new controller tests pass.

### U7. Remove the native integration

- **Goal:** Delete everything that exists only for the companion native service (R14).
- **Requirements:** R14.
- **Dependencies:** U6.
- **Files:**
  - Delete: `lib/native-contract.ts`, `compatibility/NATIVE-INTEGRATION.md`, `compatibility/UPSTREAM-DEPENDENCY.md`, `compatibility/apply-native.mjs`, `compatibility/bb-execution-policy.patch`, `compatibility/native-manifest.json`.
  - Edit: `package.json` (`files` list), `tests/backend.test.ts`.
- **Approach:** Keep `compatibility/BB-LICENSE.txt` only if a remaining file still embeds BB source; otherwise remove it and its `THIRD_PARTY_NOTICES.md` entry. Leave `compatibility/QUOTA-SOURCES.md` and `compatibility/UPGRADING-FROM-ECONOMY.md` in place. The BB "native quota" code in `lib/quota*.ts` is unrelated and stays.
- **Test scenarios:**
  - A source scan finds no `experimental_executionPolicies`, `bb.execution-policy/v1` or `native-contract` reference in shipped files.
- **Verification:** `npm run build` produces a package without the removed files.

### U8. Docs, upgrade note and release metadata

- **Goal:** Tell users what Downshift now does on stock BB and how to upgrade from the patched build (R13, R15).
- **Requirements:** R13, R15; KTD10.
- **Dependencies:** U7.
- **Files:** `README.md`, `PLUGIN_OVERVIEW.md`, `skills/downshift/SKILL.md`, `package.json` (description, next minor pre-release version), `control.tsx` (the switch description text for R13).
- **Approach:** State the floor, the first-turn hold, hold-on-failure and "Send now", the two paths Downshift cannot intercept, the post-OFF first-turn hold, and the uninstall behavior. Add an "Upgrading from the patched build" section: turn Downshift OFF there, wait until it reads Off, then upgrade BB and the plugin. Remove every claim that stock BB is unsupported.
- **Test expectation:** none -- documentation and metadata only; U7's scan covers stale native references in shipped files.
- **Verification:** A reader of README alone can install, switch and uninstall without the compatibility guide, and no doc mentions the companion build as required.

---

## Verification Contract

| Gate | Command or check | Applies to | Done signal |
|---|---|---|---|
| Types | `npm run check` | U2–U8 | No TypeScript errors |
| Unit and SDK-harness tests | `npm test` | U2–U7 | All tests pass, including the new journal, decision, reconciler and controller suites |
| Package build | `npm run build` | U6–U8 | `bb plugin build` succeeds and the package omits the removed native files |
| Prototype evidence | U1 observations | U1 | Both Deferred to Implementation questions answered, Goal Capsule stop conditions checked |
| Live acceptance | Install the built plugin on a stock BB 0.51.0 host and run AE1–AE6 and AE8 with the cheapest available Downshift model; check AE7 by uninstalling at the end | after U8 | Each AE behaves as written; the thread's execution record shows which model ran |

The live pass sends real turns and uses a little provider quota; keep it to the AE list.

---

## Definition of Done

- Every unit's Verification holds and every gate in the Verification Contract passes.
- On stock BB 0.51.0 the switch turns ON and OFF with only model selection as setup, and both Success Criteria hold in the live pass.
- No shipped file references the native execution-policy capability, and the README states the stock behavior from R15 and the upgrade step from KTD10.
- Prototype code from U1 and any abandoned approach are absent from the diff.
- The PR description carries the U1 observations, and any owner decision triggered by a stop condition is recorded there.
