# Store-listing screenshots

Captured 2026-07-25 from the EvenHub simulator's glasses framebuffer
(`GET /api/screenshot/glasses`), against the local fake backend
(`scripts/fake_backend.py`) — never a scaled window capture, never a real
account.

| Folder | What it is | Size |
| --- | --- | --- |
| [genesis/](genesis/) | Genesis carousel set — EV lead | 576×288 |
| [kia/](kia/) | Kia carousel set — hybrid/fuel lead | 576×288 |
| [hyundai/](hyundai/) | Hyundai carousel set — hybrid/fuel lead | 576×288 |
| [phone/](phone/) | Bonus: phone screens per brand accent (hero slot / Discord / Reddit) | 780×1688 |

Each brand folder has its own INDEX.md with the exact per-shot values.

## Two files per glasses shot

Every capture is written twice, matching the convention the earlier flat files
in this directory already used:

* `<name>.png` — the framebuffer flattened onto black. **This is the carousel
  asset**; the raw frame's background is fully transparent and would render as
  whatever sits behind it.
* `<name>-transparent.png` — the raw RGBA framebuffer exactly as the simulator
  returned it (lit pixels `rgba(0,255,0,255)`, background `rgba(0,255,0,0)`),
  for compositing over artwork.

Both are 576×288 native. Nothing is scaled, cropped or retouched at any point:
the flatten is a paste onto a black canvas of identical size, and every file's
dimensions were re-read from disk after writing.

## Capture conditions

* `FINDER_DEBUG` is `false` in the shipped source, so the finder's telemetry
  strip and its container do not exist in these builds — no debug overlay
  appears in any frame.
* Warnings were delivered through `FAKE_WARNINGS_FILE` rather than
  `FAKE_WARNINGS`: the glasses show a car-reported warning **once per launch**
  for five seconds, and the simulator's automation server only comes up after
  the app has already settled on the HUD. Arming the file mid-session and
  returning to the HUD from the menu makes the paint happen on cue instead of
  in an unreachable window at boot.
* The finder frames come from the scripted `VITE_FAKE_GPS=walk` pedestrian, at
  the moment it has turned onto the car — 140 m out, diagonal arrow.
* `FAKE_PARKED_MINUTES_AGO=47` produces the "parked 47m ago" staleness line.

## Legacy files

`01-hud-main*.png`, `02-actions-menu*.png`, `03-hud-charging*.png` and
`04-connecting*.png` in this directory are the older, pre-brand-split captures.
They are unbranded Genesis-era frames and are superseded by `genesis/`.
