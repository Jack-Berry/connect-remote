import { getTextWidth, pxTruncate } from "@evenrealities/pretext";

import type { VehicleStatus } from "./api";
import { BRAND } from "./brand";
import type { FinderView } from "./finder";
import type { AppSettings } from "./settings";
import {
  formatTemp,
  nextVehicleId,
  resolveTempUnit,
  vehicleShortLabel,
} from "./settings";

// Two-layer UI on the 576x288 canvas:
//   Layer 1 (HUD)  — one justified status row on top, charging/notes
//                    bottom-centre, invisible full-screen event layer.
//   Layer 2 (menu) — firmware list container as a left sidebar + an info
//                    panel text container on the right.
export const HUD_CONTAINER = { containerID: 1, containerName: "hud" };
export const HUD_ROW_CONTAINER = { containerID: 4, containerName: "hudrow" };
export const HUD_NOTE_CONTAINER = { containerID: 5, containerName: "hudnote" };
export const MENU_LIST_CONTAINER = { containerID: 2, containerName: "menu" };
export const MENU_INFO_CONTAINER = {
  containerID: 3,
  containerName: "menuinfo",
};
export const CONNECT_CONTAINER = { containerID: 6, containerName: "connect" };
export const CONNECT_SPIN_CONTAINER = {
  containerID: 7,
  containerName: "connectspin",
};
//   Layer 3 (finder) — "Find my car": an arrow cell, a headline, and a footer
//                      block, each at a fixed y so nothing reflows when the
//                      arrow appears and disappears mid-walk.
export const FINDER_CONTAINER = { containerID: 8, containerName: "finder" };
export const FINDER_ARROW_CONTAINER = {
  containerID: 9,
  containerName: "finderarrow",
};
export const FINDER_MAIN_CONTAINER = {
  containerID: 10,
  containerName: "findermain",
};
export const FINDER_FOOT_CONTAINER = {
  containerID: 11,
  containerName: "finderfoot",
};
// Debug-build telemetry strip along the finder's empty top edge (see
// FINDER_DEBUG in main.ts). Not part of the release layout.
export const FINDER_DEBUG_CONTAINER = {
  containerID: 12,
  containerName: "finderdebug",
};
// The circled-arrow image (Round 3). Lives beside the glyph containers: the
// page carries both, and the glyph cell is the live fallback if the host
// rejects image pushes over real BLE (formally unverified until this build).
export const FINDER_IMG_CONTAINER = {
  containerID: 13,
  containerName: "finderimg",
};

// Geometry shared with main.ts. Sidebar is wide enough for the longest item
// label ("Refresh · updated 14:12" ≈ 200px + list item padding).
export const MENU_LIST_WIDTH = 272;
export const HUD_PADDING = 4;
// Bottom band geometry. Three ~32px lines ending flush with the panel's
// bottom edge (192 + 96 = 288), so the everyday one- and two-line content
// lands on exactly the pixels it did when this box was 64px at y=224 — see
// bottomAlign. The third line exists for a warning stacked above a charging
// PHEV's EV+charging pair, the tallest combination the band can produce.
export const HUD_NOTE_Y = 192;
export const HUD_NOTE_H = 96;
// Top row spans only the central 80% of the canvas — flush to the panel
// edges it looked lopsided (left item tighter to the edge than the right).
export const HUD_ROW_X = 58;
export const HUD_ROW_W = 460;
// LVGL text is always left-aligned; even spacing and centring are done by
// inserting spaces measured against the real glyph widths.
const HUD_ROW_INNER_W = HUD_ROW_W - 2 * HUD_PADDING;
const HUD_INNER_W = 576 - 2 * HUD_PADDING;
const SPACE_W = getTextWidth("x x") - getTextWidth("xx");
// Longest usable item width: sidebar minus border+padding and the firmware's
// 12px per-side item padding.
const MENU_ITEM_MAX_PX = MENU_LIST_WIDTH - 2 * 5 - 2 * 12;

function padSpaces(px: number): string {
  return " ".repeat(Math.max(0, Math.round(px / SPACE_W)));
}

// space-between with equal gaps. Aim 10px inside the true width; the leading
// space splits that slack across both ends so the row sits centred.
function justifyRow(items: string[], innerW: number): string {
  const widths = items.map(getTextWidth);
  const total = widths.reduce((a, b) => a + b, 0);
  const gap = (innerW - 10 - total) / (items.length - 1);
  if (gap < SPACE_W) return items.join(" ");
  const counts: number[] = []; // spaces between item i-1 and i
  let x = widths[0];
  let target = widths[0];
  for (let i = 1; i < items.length; i++) {
    target += gap;
    counts.push(Math.max(1, Math.round((target - x) / SPACE_W)));
    x += counts[i - 1] * SPACE_W + widths[i];
    target += widths[i];
  }
  const render = () =>
    " " +
    items.map((it, i) => (i ? " ".repeat(counts[i - 1]) : "") + it).join("");
  // Space-count estimates ignore kerning across glyph/space boundaries and the
  // leading space, so the built row can land a few px past innerW — the glasses
  // then wrap the last item onto a clipped second line. Measure the real string
  // and shave spaces (widest gap first) until it genuinely fits.
  let out = render();
  while (getTextWidth(out) > innerW) {
    const widest = counts.indexOf(Math.max(...counts));
    if (counts[widest] <= 1) return items.join(" ");
    counts[widest]--;
    out = render();
  }
  return out;
}

function centerBlock(text: string, innerW: number): string {
  return text
    .split("\n")
    .map((line) => padSpaces((innerW - getTextWidth(line)) / 2) + line)
    .join("\n");
}

export type MenuKey =
  | "hud"
  | "finder"
  | "refresh"
  | "lock"
  | "unlock"
  | "climateOn"
  | "climateOff"
  | "chargeStart"
  | "chargeStop"
  | "vehicle"
  | "quit";

export interface MenuItem {
  key: MenuKey;
  label: string;
}

// Context-aware menu: show the action that makes sense for the current state;
// when a state is unknown (no data yet), offer both directions.
export function buildMenuItems(
  status: VehicleStatus | null,
  s: AppSettings,
): MenuItem[] {
  const items: MenuItem[] = [{ key: "hud", label: "Return to HUD" }];

  const lock: MenuItem = { key: "lock", label: "Lock" };
  const unlock: MenuItem = { key: "unlock", label: "Unlock" };
  const climateOn: MenuItem = {
    key: "climateOn",
    label: `Climate on (${formatTemp(s.climateTemp, resolveTempUnit(s))}${
      s.climateDefrost ? " +defrost" : ""
    }${s.climateHeating ? " +heat" : ""})`,
  };
  const climateOff: MenuItem = { key: "climateOff", label: "Climate off" };
  const chargeStart: MenuItem = { key: "chargeStart", label: "Start charging" };
  const chargeStop: MenuItem = { key: "chargeStop", label: "Stop charging" };

  const locked = status?.locked ?? null;
  if (locked === true) items.push(unlock);
  else if (locked === false) items.push(lock);
  else items.push(lock, unlock);

  const climate = status?.climate_on ?? null;
  if (climate === true) items.push(climateOff);
  else if (climate === false) items.push(climateOn);
  else items.push(climateOn, climateOff);

  // Charging actions only when the car verifiably plugs in: hidden for
  // HEV/ICE and whenever the charging field is absent — no data is not an
  // EV. (Climate and lock/unlock stay universal above.)
  const pt = status?.powertrain ?? "UNKNOWN";
  const charging = status?.charging ?? null;
  if (charging != null && pt !== "HEV" && pt !== "ICE") {
    items.push(charging ? chargeStop : chargeStart);
  }

  // Always offered, unlike the charging actions above — and deliberately so.
  // A missing car position is transient (asleep car, stale cache, a status
  // that hasn't landed yet), where charge actions on an ICE are permanently
  // inapplicable. An item that comes and goes reads as a bug; the finder's
  // "Car position unknown" state explains itself and is the better answer.
  items.push({ key: "finder", label: "Find my car" });

  // Multi-car accounts only: nextVehicleId returns nothing when there is
  // nothing to switch to, so single-car users never see this. Names the car
  // it moves TO rather than the current one — the HUD top row already shows
  // where you are, so the menu is free to say where the tap goes.
  const nextId = nextVehicleId(s.vehicles, s.selectedVehicleId);
  const next = s.vehicles?.find((v) => v.id === nextId);
  if (next) {
    items.push({ key: "vehicle", label: `Switch to ${vehicleShortLabel(next)}` });
  }

  // Cached /status only — force refresh is deliberately not on the glasses.
  const updated = timeOf(status?.last_updated ?? null);
  items.push({
    key: "refresh",
    label: updated === "?" ? "Refresh" : `Refresh · updated ${updated}`,
  });

  // Explicit exit path in the list, alongside double-tap: both open the
  // system close dialog.
  items.push({ key: "quit", label: "Quit" });

  return items.map((i) => ({
    ...i,
    label: pxTruncate(i.label, MENU_ITEM_MAX_PX),
  }));
}

/**
 * Which items survive when the host will only take a short list, best first.
 * "Find my car" ranks second — immediately after the way back — because a
 * truncated menu that can't reach the finder is a menu that can't do the one
 * thing this round exists for. (1.4.4 shipped a blind `slice(0, 3)`, which cut
 * exactly that item and stranded the owner.)
 *
 * Quit ranks third so it survives even a three-slot menu — a list with no
 * visible way out reads as broken — but `prioritiseMenu` pins it to the BOTTOM
 * of the rendered list: an exit item in the middle of the menu is a mis-tap
 * waiting to happen.
 */
export const MENU_PRIORITY: MenuKey[] = [
  "hud",
  "finder",
  "quit",
  "unlock",
  "lock",
  "climateOn",
  "climateOff",
  "vehicle",
  "refresh",
  "chargeStart",
  "chargeStop",
];

/**
 * Keep the `max` highest-priority items (`max` of 0 = no cap), then restore a
 * sensible reading order: the order `buildMenuItems` produced, with Quit last.
 *
 * Lives here rather than in main.ts because main.ts is unreachable from a test
 * — the same trap that hid the 1.4.0 router regression. This function decides
 * which item a tap index means, so it is the last place in the app that should
 * be untestable.
 */
export function prioritiseMenu(items: MenuItem[], max: number): MenuItem[] {
  const tidy = (list: MenuItem[]) => [
    ...list.filter((i) => i.key !== "quit"),
    ...list.filter((i) => i.key === "quit"),
  ];
  if (!max || items.length <= max) return tidy(items);
  const rank = (i: MenuItem) => {
    const r = MENU_PRIORITY.indexOf(i.key);
    return r === -1 ? MENU_PRIORITY.length : r;
  };
  const kept = new Set(
    [...items].sort((a, b) => rank(a) - rank(b)).slice(0, max),
  );
  return tidy(items.filter((i) => kept.has(i)));
}

/**
 * Do these two lists describe the same on-screen menu?
 *
 * CALLERS MUST COMPARE LIKE WITH LIKE. This is the diff that decides whether a
 * status poll may leave the menu alone or must rebuild the whole page, and it
 * was fed a freshly-built (untruncated) list on one side and the truncated list
 * actually on screen on the other. Those can never be equal once the host caps
 * the item count, so every poll rebuilt the menu — including the one `openMenu`
 * fires the instant the menu appears. That rebuild recreates the list container
 * under the user's finger: the host's selection resets to item 0, so a tap
 * aimed at "Find my car" lands on "Return to HUD" and reads as the press being
 * ignored. Run the fresh list through `prioritiseMenu` with the accepted
 * variant's cap before calling this.
 */
export function sameMenu(a: MenuItem[], b: MenuItem[]): boolean {
  return (
    a.length === b.length && a.every((item, i) => item.label === b[i].label)
  );
}

function timeOf(iso: string | null | undefined): string {
  if (!iso) return "?";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "?";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function chargingLine(status: VehicleStatus): string {
  let c = "Charging";
  if (status.charge_eta_minutes != null) {
    const h = Math.floor(status.charge_eta_minutes / 60);
    const m = status.charge_eta_minutes % 60;
    c += ` (${h ? `${h}h` : ""}${m}m left)`;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Honest degradation: an energy line renders only when its fields are
// genuinely present — an absent field draws nothing, never "0%", "?" or
// "undefined". The proxy guarantees fuel fields are never sent for an EV
// (every EV payload upstream carries a vestigial fuelLevel: 0), so presence
// here can be trusted.

/** Shown in place of a range the car has given us but we do not believe. */
export const RANGE_PENDING = "Updating";

/** True when a reported range contradicts the tank or battery beside it.
 *
 *  Zero range with charge left is not a state a car can actually be in; it is
 *  what one reports for a few seconds after being woken, typically by a
 *  command, before it recomputes. A beta tester hit exactly that: lock the
 *  doors, and the HUD claimed 0 range on a car sitting at 68%.
 *
 *  Printing that 0 is the most alarming lie this display can tell, so the
 *  reading is treated as not-yet-arrived instead. Deliberately narrow: a
 *  genuinely flat car reports ~0 on BOTH numbers and still shows its 0,
 *  because then it is true.
 */
function rangePending(range: number | null | undefined, level: number | null | undefined): boolean {
  return range === 0 && level != null && level > 0;
}

// EV-side items in HUD order: range, then SoC.
function evItems(status: VehicleStatus): string[] {
  const items: string[] = [];
  if (rangePending(status.range_value, status.soc_percent)) {
    items.push(RANGE_PENDING);
  } else if (status.range_value != null) {
    const unit = status.range_unit ?? "";
    items.push(`${status.range_value}${unit ? ` ${unit}` : ""}`);
  }
  if (status.soc_percent != null) items.push(`${status.soc_percent}%`);
  return items;
}

// "Fuel 62% · 310mi" — either half alone if that's all the car reports.
function fuelLine(status: VehicleStatus): string | null {
  const parts: string[] = [];
  if (status.fuel_level_percent != null)
    parts.push(`${status.fuel_level_percent}%`);
  // Same rule on the fuel side: a tank with petrol in it does not do 0 miles.
  if (rangePending(status.fuel_range, status.fuel_level_percent))
    parts.push(RANGE_PENDING);
  else if (status.fuel_range != null)
    parts.push(`${status.fuel_range}${status.range_unit ?? ""}`);
  return parts.length ? `Fuel ${parts.join(" · ")}` : null;
}

export function hasEnergyData(status: VehicleStatus | null): boolean {
  return (
    status != null && (evItems(status).length > 0 || fuelLine(status) != null)
  );
}

// True when the car reports both sides (PHEV, or an UNKNOWN with genuine
// fuel evidence and EV data). Both-sides cars split across the two HUD
// containers: fuel keeps the top row (like HEV/ICE), the EV side moves to
// the bottom line — one row can't comfortably hold both on 576px.
function isBothSides(status: VehicleStatus): boolean {
  return fuelLine(status) != null && evItems(status).length > 0;
}

// Widest the first row item may be. The row also carries the lock word and
// an energy reading, so the label gets roughly a third of the inner width —
// enough for "IONIQ 5 N", short of crowding the fields that carry data.
const HUD_LABEL_MAX_W = 140;

/** First item of the top row: the car's name, but only when the account
 *  holds more than one car and the proxy actually told us which this is.
 *  With a single car the brand word is the better label (the name is often
 *  just the model again), and an older proxy sends neither field — both
 *  cases keep the pre-multi-car display. */
export function hudLabel(status: VehicleStatus | null): string {
  const count = status?.vehicle_count;
  const name = status?.vehicle_name?.trim();
  if (count != null && count > 1 && name) return pxTruncate(name, HUD_LABEL_MAX_W);
  return BRAND.name;
}

// HUD top row: car/brand · lock state · whatever energy data the car genuinely
// reports (EV: range + SoC; HEV/ICE/PHEV: fuel), evenly spaced. Nothing
// else lives on the HUD except the bottom line.
export function formatHudRow(status: VehicleStatus | null): string {
  const lock =
    status?.locked == null ? "Lock ?" : status.locked ? "Locked" : "UNLOCKED";
  // No data yet (pre-first-fetch): the placeholders read as "loading",
  // not as a car reporting zeros.
  if (!status) {
    return justifyRow([BRAND.name, lock, "range ?", "?%"], HUD_ROW_INNER_W);
  }
  const items = [hudLabel(status), lock];
  const fuel = fuelLine(status);
  if (isBothSides(status)) items.push(fuel as string);
  else if (fuel) items.push(fuel);
  else items.push(...evItems(status));
  // Shouldn't happen since both-sides cars split across the containers,
  // but flag rather than silently wrap if a row still runs long.
  if (getTextWidth(items.join(" ")) > HUD_ROW_INNER_W) {
    console.warn(`HUD row overflows 576px: ${items.join(" | ")}`);
  }
  return justifyRow(items, HUD_ROW_INNER_W);
}

// How many ~32px text lines the bottom band's container can hold. The band is
// bottom-aligned by padding short blocks up to this many lines, so the
// everyday one-line content (charging / a note) sits exactly where it always
// has while a three-line stack still has somewhere to go. See
// HUD_NOTE_Y/HUD_NOTE_H in main.ts — they must agree with this.
export const HUD_NOTE_LINES = 3;

// HUD bottom block, centred and bottom-aligned. Transient notes (command sent
// / errors) take precedence over everything, then, stacked top-down:
//   · a car-reported warning (~5 s, highest severity only — see warnings.ts);
//   · both-sides cars (PHEV): the EV line ("25 mi  55%"), with the charging
//     line stacked directly below it while charging — same spot where a
//     pure EV's charging line lives;
//   · pure EV: the charging line while charging;
//   · a car with no renderable energy data at all: an honest "limited data"
//     notice so the near-empty top row doesn't read as a malfunction.
//
// The warning STACKS ABOVE the energy lines rather than evicting them: on a
// PHEV that band is the car's only EV readout, and blanking it for five
// seconds to report low washer fluid would be a bad trade. It does replace
// the "limited data" fallback, which exists only to fill an empty band.
export function formatHudBottom(
  status: VehicleStatus | null,
  note = "",
  warning = "",
): string {
  let text = note;
  if (!text) {
    const lines: string[] = [];
    if (warning) lines.push(warning);
    if (status) {
      if (isBothSides(status)) lines.push(evItems(status).join("  "));
      if (status.charging) lines.push(chargingLine(status));
      if (!lines.length && !hasEnergyData(status))
        lines.push("Limited data for this vehicle");
    }
    text = lines.join("\n");
  }
  if (!text) return " ";
  return bottomAlign(centerBlock(text, HUD_INNER_W));
}

// Pad a block up to HUD_NOTE_LINES with blank lines ON TOP. The container
// renders from its top edge, so without this a two-line block would start
// where a one-line block starts and the whole band would visibly jump every
// time the charging line appeared. A space, not an empty string: an empty
// line's height is the renderer's business, a space's is not.
function bottomAlign(block: string): string {
  const lines = block.split("\n");
  const pad = Math.max(0, HUD_NOTE_LINES - lines.length);
  return [...Array(pad).fill(" "), ...lines].join("\n");
}

// Connecting page: no HUD until the first successful /status — a HUD of
// empty values reads as "the car is broken". The spinner (one 90° step per
// second, plain text-frame swap — this display has no native animation)
// lives in its own fixed-position cell so nothing shifts between frames,
// and the corner triangles all fill the same square box, so the filled
// corner rotates evenly around the glyph's own centre. (◐◑ exist in the
// firmware font but ◓◒ don't, so a half-circle spin isn't possible.)
export const SPINNER_FRAMES = ["◤", "◥", "◢", "◣"];
export const CONNECT_SPIN_W = 64;
export const CONNECT_SPIN_X = (560 - CONNECT_SPIN_W) / 2;

export const CONNECTING_TEXT = centerBlock("Connecting…", HUD_INNER_W);

export function spinnerFrame(i: number): string {
  const frame = SPINNER_FRAMES[i % SPINNER_FRAMES.length];
  return (
    padSpaces((CONNECT_SPIN_W - 2 * HUD_PADDING - getTextWidth(frame)) / 2) +
    frame
  );
}

export function formatConnectFail(
  message: string,
  hint = "Tap to retry · double-tap to exit",
): string {
  return centerBlock(`${message}\n${hint}`, HUD_INNER_W);
}

// ---------------------------------------------------------------------------
// Car finder screen. finder.ts decides *what* it says; this decides where the
// characters land.

// Fixed geometry: the arrow cell keeps its own row whether or not there's an
// arrow in it, so the headline never jumps as the user starts and stops
// walking.
export const FINDER_ARROW_Y = 36;
export const FINDER_ARROW_H = 72;
export const FINDER_MAIN_Y = 108;
export const FINDER_MAIN_H = 48;
export const FINDER_FOOT_Y = 160;
export const FINDER_FOOT_H = 128;

// Image-arrow layout (Round 3, owner's mockup: big circled arrow dominant,
// distance beneath). The 144px image is the SDK's height cap; everything
// else packs around it on the 288px panel:
//   0–36    debug strip (blank in release builds)
//   36–180  circled arrow, centred
//   180–224 distance headline (single line)
//   224–288 detail + hint — 64px, because two ~32px text lines in a 60px box
//           trip LVGL's overflow scrollbar (a 4px bar at the right edge,
//           caught by the release-round simulator sweep)
export const FINDER_IMG_SIZE = 144;
export const FINDER_IMG_X = (576 - FINDER_IMG_SIZE) / 2;
export const FINDER_IMG_Y = 36;
export const FINDER_IMG_MAIN_Y = 180;
export const FINDER_IMG_MAIN_H = 44;
export const FINDER_IMG_FOOT_Y = 224;
export const FINDER_IMG_FOOT_H = 64;

export interface FinderContent {
  main: string;
  foot: string;
}

/**
 * The finder's text containers. The direction indicator is NOT here — it is
 * behind the DirectionIndicator interface in direction.ts, so the glyph
 * renderer can be swapped for an image-container one without touching this.
 *
 * `compact` is the image-arrow layout's foot: 60px fits two lines, so the
 * blank spacer goes and multi-line problem details fold onto one line (they
 * all fit 576px single-lined).
 */
export function formatFinder(view: FinderView, compact = false): FinderContent {
  const detail = compact ? view.detail.replace(/\n/g, " ") : view.detail;
  const footLines: string[] = [];
  if (detail) footLines.push(detail);
  if (!compact) footLines.push("");
  footLines.push(view.hint);
  return {
    main: centerBlock(view.headline, HUD_INNER_W),
    foot: centerBlock(footLines.join("\n"), HUD_INNER_W),
  };
}

/**
 * A single arrow glyph, centred by measuring the glyph itself rather than by
 * a fixed offset: the arrow set is not monospace (→ and ← are 272 units, the
 * six diagonals and verticals 224), so a fixed x-position visibly twitches
 * ~3px every time the direction crosses between a cardinal and a diagonal —
 * which is constantly, while walking. Measuring costs nothing and removes the
 * tell entirely. A blank (never an empty string) keeps the row's height so
 * the headline below it doesn't jump.
 */
export function arrowCell(glyph: string | null): string {
  if (!glyph) return " ";
  return padSpaces((HUD_INNER_W - getTextWidth(glyph)) / 2) + glyph;
}

// Right-hand info panel of the menu: compact status + feedback line.
export function formatMenuInfo(
  status: VehicleStatus | null,
  note = "",
): string {
  const lines: string[] = [];
  if (status) {
    // Same honest degradation as the HUD: render only what's present.
    const ev = evItems(status);
    const fuel = fuelLine(status);
    if (ev.length) lines.push(ev.join("  "));
    if (fuel) lines.push(fuel);
    if (!ev.length && !fuel) lines.push("Limited data for this vehicle");
    lines.push(
      status.locked == null
        ? "Lock ?"
        : status.locked
          ? "Locked"
          : "! UNLOCKED",
    );
    if (status.charging) lines.push(chargingLine(status));
    if (status.climate_on) lines.push("Climate ON");
    lines.push(
      `Updated ${timeOf(status.last_updated)}${status.stale ? " (STALE)" : ""}`,
    );
  } else {
    lines.push("No data yet.");
  }
  lines.push("");
  lines.push(note || "Tap: send\n2x tap: close app");
  return lines.join("\n");
}
