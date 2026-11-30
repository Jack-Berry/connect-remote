import type { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'

import type { VehicleInfo } from './api'

export type Bridge = Awaited<ReturnType<typeof waitForEvenAppBridge>>

export type TempUnit = 'C' | 'F'

export interface AppSettings {
  // Connected Services account. Sent per-request to the hosted proxy over
  // HTTPS; stored only in Even app bridge storage on the phone (see below).
  username: string
  password: string
  pin: string
  // hyundai_kia_connect_api region code: 1=EU 2=CA 3=US 5=AU. The numeric
  // brand code is build-time (src/brand.ts), not a setting.
  region: number
  // ALWAYS Celsius — the canonical unit for storage and for the /climate wire
  // format, regardless of what the user sees. `tempUnit` is a display/entry
  // preference only; converting on the wire is the proxy's job (it alone knows
  // what unit the region's upstream API wants). See resolveTempUnit.
  climateTemp: number
  // Display unit for every temperature the user sees. Undefined means "never
  // explicitly chosen" and is resolved from the region (US→F, else C) — so a
  // US user gets Fahrenheit without touching the toggle, and picking the
  // toggle once pins it forever after. See resolveTempUnit.
  tempUnit?: TempUnit
  climateDefrost: boolean
  // Steering wheel + rear window/mirror heat with climate
  climateHeating: boolean
  // AC/DC charge targets (percent, 50–100). These are the values ON THE FORM:
  // saved like any other preference, whether or not the car has been told
  // about them. Sending them is a separate, deliberate action.
  chargeLimitAc: number
  chargeLimitDc: number
  // The last limits we know the car accepted, and when. Persisted so a value
  // typed but never sent still offers its send button after a reload, and so
  // a value that WAS sent doesn't nag. Absent until the first successful send.
  // See `carKnownLimits` in main.ts for how this ranks against the car's own
  // reported values.
  chargeLimitsSent?: { ac: number; dc: number; at: number }
  // Kia-US only: stored device token from OTP enrollment. Contains
  // device_id + refresh_token (no credentials — they're stripped by the
  // proxy). Sent per-request so the proxy can reuse a trusted device
  // identity without storing anything server-side.
  kiaUsDeviceToken?: Record<string, unknown>
  // Last backend powertrain classification seen (raw server string — may be
  // a label this build doesn't know), and whether that status carried
  // fuel-only evidence (fuel level present, no EV battery). Persisted so the
  // phone form shows the right sections on next open without a fetch.
  lastPowertrain?: string
  lastPowertrainFuelOnly?: boolean
  // Multi-car accounts only. `selectedVehicleId` is the car every request
  // acts on; absent means "whichever the proxy picks first", which is what
  // single-car accounts and pre-picker builds do. `vehicles` caches the last
  // /vehicles answer so the picker renders on open without a round trip —
  // refreshed on every successful Test connection. Both are dropped when the
  // username changes (different account ⇒ different cars).
  selectedVehicleId?: string
  vehicles?: VehicleInfo[]
  // Display distance unit, keyed by vehicle id ("" = the car used when no
  // selector is sent). Per-car because two cars on one account genuinely
  // report different units, and the user may not want either of them. Absent
  // means "never chosen" and is resolved from region + what the car said —
  // see resolveDistanceUnit.
  distanceUnits?: Record<string, DistanceUnit>
  // What each car turned out to be, keyed by vehicle id ("" = the no-selector
  // car). Per-car so switching shows the right form instantly from cache: a
  // single account-wide value meant an EV's layout lingered on a petrol car
  // until the next poll landed, which is how a tester ended up looking at
  // charge limits on a car that cannot plug in. Supersedes lastPowertrain*,
  // which stays only to keep pre-multi-car installs correct on their one car.
  powertrains?: Record<string, { type: string; fuelOnly: boolean }>
}

export const REGIONS: { code: number; label: string }[] = [
  { code: 1, label: 'Europe' },
  { code: 2, label: 'Canada' },
  { code: 3, label: 'USA' },
  { code: 5, label: 'Australia' },
]

export const DEFAULT_SETTINGS: AppSettings = {
  username: '',
  password: '',
  pin: '',
  region: 1,
  climateTemp: 21,
  climateDefrost: false,
  climateHeating: false,
  chargeLimitAc: 80,
  chargeLimitDc: 90,
}

// Browser localStorage/IndexedDB do NOT reliably persist in the Even App
// WebView — bridge storage is the only durable store. The credentials live
// here and nowhere else: the proxy is stateless and never stores them.
//
// Renaming this key orphans every install's saved settings (the app boots as
// if unconfigured). Not brand-scoped: each brand packs as its own app with its
// own package_id, so their storage is already separate.
const KEY = 'connect-remote.settings'

export async function loadSettings(bridge: Bridge): Promise<AppSettings> {
  try {
    const raw = await bridge.getLocalStorage(KEY)
    // Pre-1.1 installs stored backendUrl/token here; those keys are simply
    // ignored and disappear on the first save of the new shape.
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) }
  } catch (err) {
    console.warn('failed to load settings, using defaults', err)
  }
  return { ...DEFAULT_SETTINGS }
}

export async function saveSettings(bridge: Bridge, settings: AppSettings): Promise<boolean> {
  return bridge.setLocalStorage(KEY, JSON.stringify(settings))
}

// PIN deliberately not required: which accounts need one varies by brand and
// region, and the proxy reports a clear 401 when it was needed and missing.
export function isConfigured(settings: AppSettings): boolean {
  return settings.username.trim() !== '' && settings.password.trim() !== ''
}

// ---------------------------------------------------------------------------
// Temperature units
//
// `climateTemp` is stored and sent in Celsius, always. These helpers convert
// only for what the user reads and types. The proxy converts to whatever the
// upstream API wants (US regions genuinely want Fahrenheit on the wire) — the
// phone must never send anything but Celsius.
// ---------------------------------------------------------------------------

// Canonical Celsius bounds, matching the proxy's own validation
// (ClimateBody.temp: ge=14, le=30). Entry in either unit clamps to these.
export const CLIMATE_MIN_C = 14
export const CLIMATE_MAX_C = 30

export function cToF(c: number): number {
  return c * 9 / 5 + 32
}

export function fToC(f: number): number {
  return (f - 32) * 5 / 9
}

// Which unit to show. An explicit choice always wins; otherwise infer from the
// account region, since region 3 (USA) is the only one whose users expect F.
// Region defaults to 1 (Europe) on a fresh install, so an untouched app shows
// Celsius until the user actually selects USA.
export function resolveTempUnit(s: AppSettings): TempUnit {
  return s.tempUnit ?? (s.region === 3 ? 'F' : 'C')
}

// Celsius is entered in 0.5 steps, Fahrenheit in whole degrees — half a degree
// F is below what any of these cars resolve, and whole-F values survive the
// round trip through 0.5°C storage (a 1°F step is 0.56°C, comfortably wider
// than the 0.25°C worst-case snapping error).
export function tempStep(unit: TempUnit): number {
  return unit === 'F' ? 1 : 0.5
}

// Input bounds in the display unit, kept strictly inside the Celsius bounds so
// a value typed at either extreme never clamps to something else on save:
// 14°C is 57.2°F, so F starts at 58 (ceil), not 57.
export function tempBounds(unit: TempUnit): { min: number; max: number } {
  if (unit === 'C') return { min: CLIMATE_MIN_C, max: CLIMATE_MAX_C }
  return { min: Math.ceil(cToF(CLIMATE_MIN_C)), max: Math.floor(cToF(CLIMATE_MAX_C)) }
}

// Display-unit value → canonical Celsius, clamped and snapped to a 0.5°C grid.
// NaN (empty/garbage field) falls back to the default rather than poisoning
// the saved settings.
export function toCanonicalC(value: number, unit: TempUnit): number {
  if (isNaN(value)) return DEFAULT_SETTINGS.climateTemp
  const c = unit === 'F' ? fToC(value) : value
  const clamped = Math.min(CLIMATE_MAX_C, Math.max(CLIMATE_MIN_C, c))
  return Math.round(clamped * 2) / 2
}

// Canonical Celsius → the number to put in the input for the display unit.
//
// Clamped to the display unit's own bounds, because rounding can land just
// outside them: 14°C is 57.2°F, which rounds to 57 while the F field starts at
// 58. Showing an out-of-range number lets the browser clamp it for us on the
// next edit, which is how a value silently changes behind the user's back.
// The half-degree that costs at the very bottom of the range is the price of
// keeping the F bounds strictly inside the Celsius ones.
export function fromCanonicalC(celsius: number, unit: TempUnit): number {
  if (unit === 'C') return celsius
  const { min, max } = tempBounds('F')
  return Math.min(max, Math.max(min, Math.round(cToF(celsius))))
}

// Canonical Celsius → a label, e.g. "21°C" or "70°F". Used on the glasses.
export function formatTemp(celsius: number, unit: TempUnit): string {
  return `${fromCanonicalC(celsius, unit)}°${unit}`
}

// Everything the phone's temperature field looks like in a given unit. Kept
// here, and as one object, so the value can't drift out of step with the
// bounds that constrain it — setting a Fahrenheit value against leftover
// Celsius min/max is exactly how a "70" silently clamps to 30.
export interface TempFieldState {
  value: string
  min: string
  max: string
  step: string
  label: string
}

export function tempFieldState(celsius: number, unit: TempUnit): TempFieldState {
  const { min, max } = tempBounds(unit)
  return {
    value: String(fromCanonicalC(celsius, unit)),
    min: String(min),
    max: String(max),
    step: String(tempStep(unit)),
    label: `Climate target temperature (°${unit})`,
  }
}

// ---------------------------------------------------------------------------
// Charge limits: what does the car actually hold?
//
// The send button is contextual — it exists only while the form disagrees with
// the car — so "what does the car hold" has to be answerable, and there are two
// sources that can disagree:
//
//   · what we last successfully sent, and
//   · what the car itself reports on /status.
//
// The car is the authority WHENEVER IT REPORTS THE FIELDS AT ALL, and the
// settle window below exists only to arbitrate between the two — it never
// applies when there is only one source. Three cases, and the third is the one
// worth stating out loud:
//
//   1. Car reports, and the send is older than the settle window → the car.
//      This is what makes a limit changed in the manufacturer's own app show up
//      here rather than being masked forever by a stale send record.
//   2. Car reports, but the send is INSIDE the window → the send. The car takes
//      30–90 s to apply, so a poll landing in that window still reports the OLD
//      values; trusting it would pop the button back up seconds after a
//      successful send and invite the user to send again.
//   3. Car reports nothing (plenty of EVs never send these fields) → the send,
//      indefinitely. The window is irrelevant here: there is no second source
//      to hand authority back to, so ageing out a send would leave the button
//      permanently offered on a car that can never satisfy it — greeting the
//      user on every launch with an action that has already been taken.
//
// With neither source we genuinely don't know; see `limitsNeedSending`.
// ---------------------------------------------------------------------------

export interface ChargeLimits {
  ac: number
  dc: number
}

/** How long a successful send outranks the car's own reported values. Covers
 *  the documented 30–90 s apply latency with room for a slow status poll. */
export const CHARGE_LIMITS_SETTLE_MS = 3 * 60_000

export function carKnownLimits(
  sent: { ac: number; dc: number; at: number } | undefined,
  reported: { ac?: number | null; dc?: number | null },
  now: number,
): ChargeLimits | null {
  const hasReported = reported.ac != null && reported.dc != null
  if (sent && (!hasReported || now - sent.at < CHARGE_LIMITS_SETTLE_MS)) {
    return { ac: sent.ac, dc: sent.dc }
  }
  if (hasReported) return { ac: reported.ac as number, dc: reported.dc as number }
  return null
}

/**
 * Should the send button be offered for these form values?
 *
 * Unknown counts as "offer it": a car that doesn't report its limits and has
 * never been sent any is exactly the case where the user has no other way to
 * find out, and a send is harmless. Silence there would leave no route to the
 * car at all.
 */
export function limitsNeedSending(
  formAc: number,
  formDc: number,
  known: ChargeLimits | null,
): boolean {
  if (!known) return true
  return formAc !== known.ac || formDc !== known.dc
}

// Phone form: does the charge-limits section (AC/DC prefs + the contextual
// send button) apply to this car? Only cars that plug in. Positive HEV/ICE hide it;
// UNKNOWN or a label this build doesn't recognise stays permissive UNLESS the
// status carried fuel-only evidence: the proxy emits fuel fields only on
// genuine fuel evidence, never for an EV (POWERTRAIN-FIELDS landmines 1–2),
// so fuel-without-EV-battery means a car that cannot plug in. No
// classification at all (older proxy, or nothing fetched yet) → show
// everything, matching pre-powertrain behaviour.
export function chargeLimitsRelevant(
  powertrain: string | null | undefined,
  fuelOnly: boolean | undefined,
): boolean {
  if (powertrain === 'EV' || powertrain === 'PHEV') return true
  if (powertrain === 'HEV' || powertrain === 'ICE') return false
  if (powertrain != null) return !fuelOnly
  return true
}

// -- Multi-car ---------------------------------------------------------------

/** Label for the car picker. Falls back through the fields the upstream may
 *  leave blank; the id is a last resort so an entry is never a blank row. */
export function vehicleLabel(v: VehicleInfo): string {
  const name = v.name?.trim()
  const model = v.model?.trim()
  if (name && model && name !== model) return `${name} (${model})`
  return vehicleShortLabel(v)
}

/** Just the car's name, for places with no room for the model too — the
 *  glasses menu is 238px wide and the prefix already spends most of it. */
export function vehicleShortLabel(v: VehicleInfo): string {
  return v.name?.trim() || v.model?.trim() || v.id
}

/** The car a "switch car" action should move to, cycling through the list.
 *
 *  Undefined when there is nothing to switch to, which is what keeps the
 *  glasses menu item off single-car accounts entirely.
 */
export function nextVehicleId(
  vehicles: VehicleInfo[] | undefined,
  currentId: string | undefined,
): string | undefined {
  if (!vehicles || vehicles.length < 2) return undefined
  const i = vehicles.findIndex((v) => v.id === currentId)
  // No selection, or one that is no longer on the account: the proxy is
  // showing the FIRST car, so next is the second. A switch that left you
  // looking at the same car would read as the button not working.
  return i < 0 ? vehicles[1].id : vehicles[(i + 1) % vehicles.length].id
}

/** Show the picker only when there is a choice to make. One car (or a proxy
 *  too old to answer /vehicles) means the row is noise. */
export function vehiclePickerVisible(vehicles: VehicleInfo[] | undefined): boolean {
  return (vehicles?.length ?? 0) >= 2
}

/** The selection to store given the cars actually on the account. A saved id
 *  that is no longer listed (car sold, account changed) is dropped rather
 *  than sent — the proxy would 404 it. Single-car accounts store nothing, so
 *  they keep behaving exactly as they did before the picker existed. */
export function resolveSelectedVehicle(
  saved: string | undefined,
  vehicles: VehicleInfo[] | undefined,
): string | undefined {
  if (!vehicles || vehicles.length < 2) return undefined
  if (saved && vehicles.some((v) => v.id === saved)) return saved
  // Pin the default explicitly: "first in the list" is upstream ordering,
  // which is not guaranteed stable between logins, so leaving it unset risks
  // silently switching cars on the user.
  return vehicles[0].id
}

// -- Distance units ----------------------------------------------------------
//
// Two cars on ONE account can report DIFFERENT distance units. A US tester's
// EV reported miles and his petrol car kilometres, so the HUD changed units
// when he switched cars. The unit is read per-vehicle from whichever range
// field that car populates (see the proxy's `range_unit`), and nothing
// upstream forces them to agree.
//
// So the app picks a display unit and converts into it, rather than printing
// whatever each car happened to say. Same shape as the temperature settings
// above: canonical data in, display preference on top.

export type DistanceUnit = "mi" | "km";

const MI_PER_KM = 0.621371;

/** The unit a region settles on its own, or undefined where it cannot.
 *
 *  Region 1 is "Europe" and holds both the UK (miles) and metric Europe, so
 *  it decides nothing — which is exactly why the car has to be asked there.
 */
const REGION_DISTANCE_UNIT: Record<number, DistanceUnit> = {
  2: "km", // Canada
  3: "mi", // USA
  5: "km", // Australia
};

/** Which unit to SHOW for a given car.
 *
 *  An explicit per-car choice always wins. Failing that the region decides
 *  where it can: a US account gets miles even though its cars disagree with
 *  each other, which is the whole reason this exists. Only ambiguous regions
 *  fall through to what the car reported, because there the car is the better
 *  witness — a UK account genuinely reports miles and region 1 cannot tell it
 *  apart from metric Europe.
 *
 *  Known gap: two cars on ONE European account that report different units
 *  still display differently until the user taps the toggle. Region cannot
 *  break that tie and guessing would silently mislabel a UK user's miles.
 */
export function resolveDistanceUnit(
  s: AppSettings,
  vehicleId: string | undefined,
  reported: string | null | undefined,
): DistanceUnit {
  const explicit = s.distanceUnits?.[vehicleId ?? ""];
  if (explicit === "mi" || explicit === "km") return explicit;
  const byRegion = REGION_DISTANCE_UNIT[s.region];
  if (byRegion) return byRegion;
  return reported === "mi" ? "mi" : "km";
}

/** Convert a distance between units, rounded to whole units (the HUD has no
 *  room for decimals and the car's own precision does not justify them).
 *
 *  An unknown source unit converts NOTHING: relabelling a number whose unit
 *  we never learned would turn "no information" into a confident wrong
 *  answer. Callers keep the value and the absent label as-is.
 */
export function convertDistance(
  value: number,
  from: string | null | undefined,
  to: DistanceUnit,
): number {
  if (from !== "mi" && from !== "km") return value;
  if (from === to) return value;
  return Math.round(to === "mi" ? value * MI_PER_KM : value / MI_PER_KM);
}

/** Rewrite a status so every distance in it is in the user's display unit.
 *
 *  Done once, where the status enters the app, rather than in each renderer:
 *  the HUD, the menu and the car finder all read these fields, and a unit
 *  conversion applied in three places is a unit conversion missed in one.
 *
 *  `range_unit` covers range_value, fuel_range and total_range together (the
 *  proxy derives one unit per response), so they convert as a set. A status
 *  whose unit we never learned is returned untouched.
 */
export function normaliseStatusDistance<
  T extends {
    range_unit?: string | null;
    range_value?: number | null;
    fuel_range?: number | null;
    total_range?: number | null;
  },
>(status: T, s: AppSettings, vehicleId: string | undefined): T {
  const from = status.range_unit;
  if (from !== "mi" && from !== "km") return status;
  const to = resolveDistanceUnit(s, vehicleId, from);
  if (from === to) return status;
  const conv = (v: number | null | undefined) =>
    v == null ? v : convertDistance(v, from, to);
  return {
    ...status,
    range_unit: to,
    range_value: conv(status.range_value),
    fuel_range: conv(status.fuel_range),
    total_range: conv(status.total_range),
  };
}

/** What we last learned about a given car, for rendering the form before any
 *  status arrives.
 *
 *  Falls back to the pre-multi-car single-car fields ONLY when there is no
 *  selector: on a multi-car account those fields describe whichever car was
 *  looked at last, so applying them to a different car is exactly the bug
 *  this replaced. An unknown car returns nothing and the form stays
 *  permissive until its first status.
 */
export function powertrainFor(
  s: AppSettings,
  vehicleId: string | undefined,
): { type: string | undefined; fuelOnly: boolean | undefined } {
  const per = s.powertrains?.[vehicleId ?? ""];
  if (per) return { type: per.type, fuelOnly: per.fuelOnly };
  if (!vehicleId) {
    return { type: s.lastPowertrain, fuelOnly: s.lastPowertrainFuelOnly };
  }
  return { type: undefined, fuelOnly: undefined };
}
