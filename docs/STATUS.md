# Status

Release history is in the git tags; the plan and requirements (R1–R18,
AE1–AE8) are in `docs/plans/2026-12-09-1351-feat-downshift-stock-bb-plan.md`.

## Current

- 0.2.0-rc.2 (tag `v0.2.0-rc.2`, 2026-12-09) runs on stock BB 0.51.0 and newer
  without a core patch: the `message.dispatch` hook holds a turn, the plugin
  rewrites it to the Downshift profile and pins the model on the thread
  (PR #1). It includes the upstream changes: the hideable header switch, the
  sidebar panel, protection of a manual OFF, and keeping the model choice on BB
  older than 0.51.0 (PR #2).
- A model field where a model was chosen by hand shows that model until the
  page reloads, although the turn runs on the Downshift model. This is a BB
  limit, described in the README.

## Acceptance

- AE1–AE8 passed on 2026-12-09 on a separate empty BB for 0.2.0-rc.1. AE3 (a
  host without the model) passed in part: the error text was checked live,
  there was no second host. See «Live acceptance» in PR #1.

## Installed

- On the owner's main BB (the server host), 0.2.0-rc.2 from the `ponomr` fork
  has been installed since 2026-12-09: `running`, choice Opus → Sonnet medium,
  mode OFF (checked with `bb plugin list` and `economy_state`).

## Changing the install source

A change of the install source (another git repository) needs
`bb plugin remove`, which wipes the plugin's KV. Before removing, save the
choice through the RPC `economy_configuration`; after installing, restore it
through `economy_configure` (done this way on 2026-12-09).

## Upstream

- PR to the original plugin repository:
  beaverbeard/bb-plugin-downshift#6, from the fork branch `feat/stock-bb`;
  waits for the author. Merge only on the owner's word (task DOWN-4).
