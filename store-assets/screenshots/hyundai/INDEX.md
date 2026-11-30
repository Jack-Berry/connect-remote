# Hyundai — store carousel set

576×288 glasses framebuffer captures. Build: `VITE_BRAND=hyundai`.

Shots 1–4 use an **HEV** fake car (a hybrid that never plugs in), locked — the
hybrid-first set. Shot 5 is the **EV** variant of the same app; see the note at
the bottom.

| # | File | On screen |
| --- | --- | --- |
| 1 | [hyundai-01-hud-hybrid-fuel.png](hyundai-01-hud-hybrid-fuel.png) | `Hyundai · Locked · Fuel 62% · 310mi` — the hybrid-first HUD |
| 2 | [hyundai-02-hud-warning-tyre-pressure.png](hyundai-02-hud-warning-tyre-pressure.png) | Same fuel HUD with `Car reports low tyre pressure` on the bottom line |
| 3 | [hyundai-03-actions-menu-no-charge.png](hyundai-03-actions-menu-no-charge.png) | Actions menu — Return to HUD / Unlock / Climate on (21°C) / Find my car / Refresh · updated / Quit. **No charge actions**: an HEV never reports a charging state, so they are correctly absent |
| 4 | [hyundai-04-finder-walking-140m.png](hyundai-04-finder-walking-140m.png) | Find my car mid-walk: circled image arrow pointing up-left, `140m`, `parked 47m ago` |
| 5 | [hyundai-05-hud-ev-charging.png](hyundai-05-hud-ev-charging.png) | **EV variant**: `Hyundai · Locked · 317 mi · 82%` with `Charging (1h35m left)` — the same car sold as an EV, for a listing that leads on electric |

Each also exists as `*-transparent.png` (raw RGBA framebuffer). See
[../INDEX.md](../INDEX.md) for which one to hand the store.

## The values behind the shots

| Field | Value | Source |
| --- | --- | --- |
| powertrain | `HEV` | `FAKE_HEV=1` |
| fuel | 62% / 310 mi | `FAKE_HEV=1` |
| EV fields | absent entirely | an HEV reports none |
| charging | `null`, not `false` | the car never says, so neither does the fake |
| locked | true | fake provider default |
| warning | `tyre_pressure_low` | `FAKE_WARNINGS_FILE`, armed mid-session |
| parked | 47 minutes ago | `FAKE_PARKED_MINUTES_AGO=47` |
| phone position | scripted walker, 140 m out and closing | `VITE_FAKE_GPS=walk` |

Shot 3 is the point of the hybrid set: `buildMenuItems` hides the charge actions
whenever the powertrain is HEV/ICE **or** the charging field is missing, and this
car satisfies both. A menu with `Start charging` on a hybrid would be the bug
this shot proves absent.

## The EV variant (shot 5)

Shots 1–4 are the hybrid car, because that is what leads the Hyundai range. Shot 5
is the *same app* against an EV: range and state of charge on the top row, the
charging line on the bottom. It is captured from the fake provider's EV default
(`FAKE_HEV` unset), so it is the identical configuration behind the Genesis set —
only the brand word differs.

Use it in place of shot 1 if the listing leads on electric. Note that the menu in
shot 3 belongs to the hybrid car and has no charge actions; pairing shot 5 with
it would show an EV whose menu can't start or stop charging. Either use
[../genesis/genesis-03-actions-menu.png](../genesis/genesis-03-actions-menu.png)
as the reference for what the EV menu looks like, or ask for an EV menu capture
in Hyundai branding.
