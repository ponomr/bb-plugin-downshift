---
name: downshift
description: Check Downshift compatibility and its selected-provider mode or automatic quota threshold.
---

Read state with `bb plugin rpc call downshift economy_state --json`.
Downshift needs stock BB 0.51.0 or newer; older BB reports it as unsupported.
It works through BB's message dispatch hook: while ON it rewrites held turns of
the selected provider to the Downshift profile and pins it on the thread. Do not
patch a runtime or change thread options by hand to imitate it. A message held
with a Downshift reason is released once the profile applies; BB's Send now runs
it as requested. Edited-message re-sends and compaction are not intercepted.

Switch only on the user's request with `economy_set`, input `{enabled,
expectedGeneration, requestId, configurationId}`: the state's `generation` and
`configurationId`, and a fresh UUID per request (a repeated UUID is not applied
twice). A stale generation is refused as a conflict; re-read state and ask again.
OFF restores in the background: `phase: "disabling"` means threads are still
being restored, `"off"` means done. Held threads and their reasons are listed in
`pending` and, for an offline host or a model the host does not offer, `unavailable`.

New installs require an explicit main-model and Downshift-model selection from
BB’s live catalog. No provider or main model is preselected. OFF restores each
thread’s original profile. Optional auto uses the selected provider's native BB
quota on the primary machine at <=5% remaining. Exact primary-model limits and
real shared limits apply; Claude family matching uses explicit native metadata.
A low foreign-model limit alone cannot trigger it. A provider with no native
usage capability needs a quota source, never an estimated context/budget proxy.

Issuer keys give account scope. Without them the current provider/machine
connection is the scope: no invented identity and no replay of saved uncertain
connection decisions. A fresh decision gets a new UUID, durable save, another
fresh reading and generation CAS. Undetectable account changes are not proven isolated.
Manual OFF is durable until dated reset or confirmed >5% recovery for undated
quota. Anonymous undated groups require all original members to recover;
unknown/error, reorder, label changes or disappearance are not recovery.
Never toggle a user's global mode merely for QA; no model calls are needed.

A full shared quota cannot be bypassed by choosing a smaller model.

Turn Downshift OFF before disabling or uninstalling it; removed while ON, touched
threads keep the Downshift model until changed by hand. The quota adapter reads
only the selected provider on the primary machine, never a sum of accounts or
unrelated providers. All user-facing Downshift text is English.
