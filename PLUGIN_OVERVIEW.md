## Your BB profiles

Switch BB threads between model profiles you choose. Downshift supports models
and providers available in BB with a confirmed native catalog. Choose your
provider, main model and a smaller Downshift profile from that same provider.

## Works on stock BB

Downshift is experimental and needs BB 0.51.0 or newer, with no patch or
companion build. It checks each new turn of the selected provider through BB's
dispatch hook. A thread's first turn while ON waits briefly while Downshift
moves it to the Downshift profile; later turns start without a hold.

If the profile cannot be applied, for example because the host is offline or
does not offer the Downshift model, the message stays queued with a reason that
names Downshift and is released once the profile applies. BB's **Send now** runs
a held message as requested. Two BB paths are not intercepted: the re-send of an
edited message and compaction.

## Your models

Setup asks **“What is your main model?”** using the live BB catalog. Choose your
provider and a smaller Downshift model from that same provider. There is no
preselected main model. Available providers with confirmed catalogs can be used;
unknown reasoning discovery is unavailable. Catalog discovery uses the primary
machine. Each execution host separately validates the selected profile.

The rabbit/turtle switch supports click, tap, swipe and keyboard controls.
OFF follows BB’s theme; ON is orange. Active work finishes naturally. Later
turns use Downshift; turning it off restores each thread’s original model,
reasoning and service tier. Other providers keep their settings. Turn Downshift
off before removing it: if it is removed while on, threads stay on the Downshift
model until you change it by hand.

## Optional automatic activation

Enable optional auto for any selected provider that exposes native quota in BB.
It triggers at **5% or less remaining** in an applicable main-model or real shared
window on the primary machine. Another model's limit alone does not trigger it.
Claude family limits use explicit native model metadata, never display labels.

Manual OFF holds until a dated window resets. For undated quota it holds until
confirmed recovery above 5%, then permits a new low episode. Indistinguishable
undated windows keep their readings and use conservative group suppression:
all original members must recover. Unknown/error or missing windows cannot rearm.
The barrier survives reload; auto never turns Downshift OFF.

Issuer account keys give account scope. When that optional key is absent, auto
uses explicit provider/machine connection scope, another fresh reading before
CAS, and a new decision UUID instead of replaying old uncertain requests.
Unreported account changes cannot be proven in connection scope; suppression
is conservative. No guessed account identity, budget or context-token percentage
is substituted for quota. A provider with no native usage source needs one before
auto can work. Shared subscription limits still apply.

All plugin text is English. No quota percentage widget is included. The plugin
uses BB’s public plugin APIs, without a separate paid API service. It never
patches an installed runtime or restarts a service.

Moving from the former Economy plugin requires an explicit OFF, completed
restoration, uninstall and new Downshift install. Settings and active state are not
imported automatically. Follow the migration
guide in the repository before changing plugin identity.
