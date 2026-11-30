# Genesis — store carousel set

576×288 glasses framebuffer captures. Fake car: **EV**, locked, charging.
Build: `VITE_BRAND=genesis`.

| # | File | On screen |
| --- | --- | --- |
| 1 | [genesis-01-hud-ev-charging.png](genesis-01-hud-ev-charging.png) | `Genesis · Locked · 317 mi · 82%`, with `Charging (1h35m left)` on the bottom line |
| 2 | [genesis-02-hud-warning-tyre-pressure.png](genesis-02-hud-warning-tyre-pressure.png) | Same HUD with `Car reports low tyre pressure` **stacked above** the charging line — the warning never evicts the energy data |
| 3 | [genesis-03-actions-menu.png](genesis-03-actions-menu.png) | Actions menu open — Return to HUD / Unlock / Climate on (21°C) / Stop charging / Find my car / Refresh · updated / Quit — with the right-hand info panel |
| 4 | [genesis-04-finder-walking-140m.png](genesis-04-finder-walking-140m.png) | Find my car mid-walk: circled image arrow pointing up-left, `140m`, `parked 47m ago` |

Each also exists as `*-transparent.png` (raw RGBA framebuffer). See
[../INDEX.md](../INDEX.md) for which one to hand the store.

## The values behind the shots

| Field | Value | Source |
| --- | --- | --- |
| powertrain | `EV` | fake provider default |
| range / SoC | 317 mi / 82% | fake provider default |
| charging | on, ETA 95 min → `1h35m left` | fake provider default |
| locked | true | fake provider default |
| warning | `tyre_pressure_low` | `FAKE_WARNINGS_FILE`, armed mid-session |
| parked | 47 minutes ago | `FAKE_PARKED_MINUTES_AGO=47` |
| phone position | scripted walker, 140 m out and closing | `VITE_FAKE_GPS=walk` |

Shot 3 is the EV menu specifically: `Stop charging` is present because the car
reports a charging state. Compare with the Kia/Hyundai menus, where it is
absent by design.
