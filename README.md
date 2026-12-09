![Downshift switch smoothly changing from original profiles to Downshift mode and back](docs/screenshots/downshift-toggle.gif)

# Downshift

Switch BB threads between model profiles you choose. Downshift supports the
models and providers available in BB with a confirmed native catalog. Choose
both your main and Downshift profiles within the same provider.

**Experimental. Requires BB 0.51.0 or newer; no patch or companion build.**
Downshift runs on stock BB through BB's message dispatch hook. On older BB the
switch stays unavailable and setup says to update BB.

## Screenshots

**Downshift on:** the turtle switch and orange theme make the active mode visible.

![Downshift enabled in BB, with the orange switch and warm interface theme](docs/screenshots/downshift-on.jpg)

**Model setup:** choose your main and Downshift models, reasoning and service tier.

![Downshift model settings in BB with the neutral theme and mode switched off](docs/screenshots/models.jpg)

## Choose your models

Open **Settings → Plugins → Downshift → Models**, or open the switch’s details.
Choose your provider, answer **“What is your main model?”**, then choose a smaller
Downshift model. All choices come from BB’s current catalog on the primary machine.
There is no preselected provider or hard-coded main model. The same model can
also be selected with a different reasoning level or service tier. Any available BB
provider can be selected when it supplies a confirmed model catalog. Models
whose reasoning discovery is still unknown are not selectable.

The Downshift model stays with the same provider to preserve existing sessions.
You choose its reasoning and service tier; the tier starts at Default. BB does
not rank model cost, so choose a model appropriate for your subscription and work.
A provider whose catalog requires a workspace must first expose those models
through BB’s primary-machine catalog; otherwise setup reports that no confirmed
models are available. Target hosts still validate the profile independently.

The main model identifies your usual workload and quota context. Turning Downshift
OFF restores **each thread’s original profile**: the model, reasoning and service
tier it had before Downshift first changed it. It does not replace every thread
with the main model. Other providers keep their execution. Active turns finish
naturally; the next new turn uses the selected profile. Change model selection
only after OFF restoration completes.

## Automatic activation

Automatic activation is optional for any selected provider that exposes quota
through BB. After saving your model selection, enable its checkbox to request
Downshift when **any applicable window has 5% or less remaining**. The observer
uses the primary machine's native `provider.usage` source through BB's SDK.
It considers exact main-model limits, Claude's explicit native model-family
metadata, and real shared-provider windows. A low limit for another model alone
does not trigger your main model. Accounts and machines are not added together.

There is no automatic OFF. With a reset date, manual OFF holds until that
window resets. Without a reset date, it holds until a fresh reading confirms
recovery above 5%; a later low episode can activate again. Indistinguishable
undated windows retain their separate readings but share a conservative decision
group: any-low triggers, and manual OFF requires all original group members to
recover. A missing member, unknown/error response or label/order change cannot
remove this barrier. OFF during unknown quota durably binds the first confirmed
windows. Existing v1 automatic records migrate conservatively.

If the provider supplies an issuer account key, decisions are account-scoped.
Otherwise decisions are explicitly **connection-scoped** to the selected provider
and primary machine. An uncertain connection-scoped request is never replayed;
a new fresh decision gets a new UUID and CAS check. Every automatic activation
requires another fresh quota reading after its durable preparation. Connection
scope cannot prove an unreported account change, so manual suppression stays
conservative across account metadata changes. No email, token or invented account
identity is used. [Quota sources and guarantees](compatibility/QUOTA-SOURCES.md)
explain this distinction.

Unknown, expired, unlimited-only, malformed or stale data never activate the
mode. A provider with no usage capability needs a native provider quota source;
context tokens, guessed budgets and spending without a known limit are not
substitutes. The observer checks every 30 seconds, without starting a model or
calling a separate account API. Shared subscription exhaustion is still a hard
limit. Model/provider changes, disposal and in-flight manual OFF cancel old
activation work. No real subscribed model call is claimed by the fixture tests.

## Control

The icon switch slides between original profiles (rabbit) and Downshift (turtle).
Click, tap or swipe it; Space, Enter and arrow keys work from the keyboard.
OFF follows the selected BB theme; ON has an orange track. The removable warm
tint follows that same theme. Cached last-confirmed ON stays visibly unconfirmed
until the server responds. Warnings expose details when needed. All text is English.

There is no quota percentage widget. Quota is read internally for automatic
activation; an independent quota display can be installed separately.

## How Downshift works on stock BB

Downshift checks every new turn of the selected provider before BB sends it.
Nothing changes in BB itself, and threads of other providers are left alone.

- **First-turn hold.** While ON, the first turn of a thread that is not yet on
  the Downshift profile waits briefly: Downshift rewrites the queued message and
  pins the Downshift model and reasoning on the thread, then releases it. Later
  turns already match and start without a hold. The composer shows the Downshift
  model. A composer where you picked another model by hand keeps showing that
  pick until you reload the page or switch threads; each turn sent from it is
  still held briefly and runs on the Downshift profile.
- **Hold, never fall back.** If the profile cannot be applied (the thread's host
  is offline, the host does not offer the Downshift model, or another error), the
  message stays queued with a reason that names Downshift. Downshift retries on
  its own and releases it once the profile applies. BB's **Send now** on a held
  message runs it as requested, bypassing Downshift; turning Downshift OFF also
  releases it on the original profile. If Downshift cannot load its stored
  state at start, turns of the selected provider are held with that error as the
  reason while it retries, and released once it loads.
- **Two paths Downshift cannot intercept.** The re-send of an edited message and
  compaction do not pass BB's dispatch hook. On a thread with the Downshift model
  pinned they normally run on it, but an edited message that explicitly asks for
  another model runs on that model.
- **Turns already running** finish on their current profile; steering a running
  turn is not intercepted.
- **After OFF.** Each touched thread gets its original model and reasoning back.
  Its service tier applies on the thread's first turn after OFF; if that turn
  would run on a different tier, it is held once and rewritten. A thread whose
  host is offline at OFF is restored later and never runs on the Downshift
  profile in the meantime. Model changes made by hand while ON are discarded.
- **Reloads and restarts.** The switch and each thread's original profile are
  stored in the plugin's own storage, so OFF still restores correctly after a
  plugin reload, BB restart, or disable and enable.

## Upgrading from the patched build

Earlier Downshift releases needed a companion BB source build. Their restore
records live in that build and stock BB cannot read them. Before upgrading, turn
Downshift **OFF** on the patched build and wait until its details read **Off**.
Then update BB to 0.51.0 or newer and install this release.

## Build and inspect

```sh
npm ci --ignore-scripts
npm rebuild better-sqlite3
npm run check
npm test
bb plugin build .
npm pack --dry-run --ignore-scripts
npm pack --ignore-scripts
```

Development tests use the SDK’s real SQLite storage harness; native Node build
tools are needed if a compatible SQLite binary is unavailable. BB builds source
for Git installs. An npm archive includes prebuilt `dist` artifacts. The SDK and
React are provided by BB; Zod is the runtime dependency. Plugins run as full-trust
server code in BB.

## Install and remove

Moving from the former Economy plugin? Follow the explicit
[OFF → uninstall → install procedure](compatibility/UPGRADING-FROM-ECONOMY.md).
The plugin ID changes to `downshift`; existing journals and settings are not
automatically migrated. Legacy v1 RPC method names remain stable.

```sh
bb plugin install . --yes
bb plugin rpc call downshift economy_configuration --json
bb plugin rpc call downshift economy_state --json
bb plugin disable downshift
bb plugin uninstall downshift
```

Configure models through the UI, then require `available:true`, no state error,
and the profile you selected. Installing alone does not enable Downshift; save
your model selection first.

**Turn Downshift OFF before you disable or uninstall it.** BB gives plugins no
uninstall step. If you remove Downshift while it is ON, touched threads stay on
the Downshift model and you change their model by hand. Messages Downshift was
holding are released by BB as they are: a message already rewritten runs on the
Downshift profile, and a message held because the profile could not be applied
runs on its requested model. Removing the plugin also removes its UI and palette
attribute.

## Privacy and license

The package ships no account data, thread history, database, configuration or
credentials. Quota normalization discards account email, plan and unrelated
fields; durable source/window identities are hashes, never raw account keys. Marketplace captures use a separate empty BB instance. Tests use the SDK's
fake host and scripted queues; they make no real model calls.

MIT. The turtle branding and rabbit/turtle control silhouettes use Material
Design Icons under Apache-2.0. Artwork,
provenance and licenses are in `assets/`.
