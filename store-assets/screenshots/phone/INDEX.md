# Phone screens — hero slot / Discord / Reddit

**Not carousel assets.** The store carousel takes the 576×288 glasses frames in
the brand folders; these are the phone-side companions for a hero image or a
post.

780×1688 px = **390 CSS px wide at DPR 2**, an iPhone-class viewport. Captured
over the Chrome DevTools Protocol with `Emulation.setDeviceMetricsOverride`
(`width: 390, height: 844, deviceScaleFactor: 2, mobile: true`) — a real mobile
viewport, not a desktop window scaled down.

| File | Screen | Accent |
| --- | --- | --- |
| [genesis-accent-phone-finder-radar-140m.png](genesis-accent-phone-finder-radar-140m.png) | Find my car radar — `140m`, "Ahead and to your left", diagonal rim arrowhead, `parked 47m ago` | Genesis bronze |
| [genesis-accent-phone-settings.png](genesis-accent-phone-settings.png) | Redesigned settings screen | Genesis bronze |
| [kia-accent-phone-finder-radar-140m.png](kia-accent-phone-finder-radar-140m.png) | Same radar frame | Kia red |
| [kia-accent-phone-settings.png](kia-accent-phone-settings.png) | Redesigned settings screen | Kia red |
| [hyundai-accent-phone-finder-radar-140m.png](hyundai-accent-phone-finder-radar-140m.png) | Same radar frame | Hyundai blue |
| [hyundai-accent-phone-settings.png](hyundai-accent-phone-settings.png) | Redesigned settings screen | Hyundai blue |

The accent is the one per-brand value in the phone stylesheet (`--accent`,
switched off `data-brand-id`), so these three pairs differ only in that colour
and the brand word — which is exactly what makes them useful side by side.

## What is on screen

* **Account** shows `a.mercer@example.com` — a reserved-domain placeholder,
  seeded through the host storage the app actually reads. The `VITE_FAKE_CREDS`
  literal (`simulator`) would have been a dev artifact sitting in the account
  field of a published image.
* **Radar** is the live scripted walk: the car dot up-left, the rim arrowhead
  agreeing with it, `R 200M` scale, `BRG 16°`. Same 140 m moment as the glasses
  finder shots, so the two surfaces can be shown as one story.
* The Genesis pair is an EV car (charge limits section present further down the
  settings page); the Kia and Hyundai pairs are the HEV car, where that section
  is hidden.

## Reproducing

The phone page needs a host bridge to boot — without one the app never fetches a
status and the finder has no car position to point at ("Your car hasn't reported
where it's parked yet"). These were captured through a local rewriting proxy that
injects a stub bridge ahead of the app module, pinning **both** `evenAppBridge`
and `EvenAppBridge` on `window`: the SDK publishes its own singleton under the
capitalised name at import time, and that singleton talks to a Flutter host that
does not exist in a plain browser. The proxy lives outside the repo — nothing in
`glasses-app/` was modified to take these.

`VITE_FINDER_AUTO=1` opens the finder four seconds after boot, which is the only
way to reach that screen without a click; the settings shot is taken afterwards
via the screen's own Back button, once everything has settled.
