/** Phone-form powertrain rule: the charge-limits section (AC/DC prefs + the
 *  contextual send button) exists only for cars that plug in. The fuelOnly
 *  flag means the status carried a fuel level with no EV battery — which the
 *  proxy only emits on genuine fuel evidence, never for an EV.
 *
 *  Also the temperature maths, and the two pure rules behind the send button:
 *  what the car is known to hold, and whether that disagrees with the form. */

import { describe, expect, it } from "vitest";

import {
  CHARGE_LIMITS_SETTLE_MS,
  DEFAULT_SETTINGS,
  type AppSettings,
  carKnownLimits,
  chargeLimitsRelevant,
  formatTemp,
  fromCanonicalC,
  limitsNeedSending,
  resolveTempUnit,
  tempBounds,
  tempFieldState,
  tempStep,
  toCanonicalC,
  resolveSelectedVehicle,
  vehicleLabel,
  vehiclePickerVisible,
  convertDistance,
  normaliseStatusDistance,
  powertrainFor,
  resolveDistanceUnit,
} from "./settings";

describe("chargeLimitsRelevant", () => {
  it("shows the section for plug-in powertrains", () => {
    expect(chargeLimitsRelevant("EV", false)).toBe(true);
    expect(chargeLimitsRelevant("PHEV", false)).toBe(true);
    // A weird status shape must never override a positive classification.
    expect(chargeLimitsRelevant("EV", true)).toBe(true);
    expect(chargeLimitsRelevant("PHEV", true)).toBe(true);
  });

  it("hides the section for positive non-plug powertrains", () => {
    expect(chargeLimitsRelevant("HEV", false)).toBe(false);
    expect(chargeLimitsRelevant("ICE", false)).toBe(false);
    expect(chargeLimitsRelevant("ICE", undefined)).toBe(false);
  });

  it("keeps UNKNOWN permissive unless the car showed fuel-only evidence", () => {
    expect(chargeLimitsRelevant("UNKNOWN", false)).toBe(true);
    expect(chargeLimitsRelevant("UNKNOWN", undefined)).toBe(true);
    expect(chargeLimitsRelevant("UNKNOWN", true)).toBe(false);
  });

  it("treats a label this build doesn't know like UNKNOWN", () => {
    expect(chargeLimitsRelevant("FCEV", false)).toBe(true);
    expect(chargeLimitsRelevant("FCEV", true)).toBe(false);
  });

  it("shows everything when no classification has ever been seen", () => {
    expect(chargeLimitsRelevant(undefined, undefined)).toBe(true);
    expect(chargeLimitsRelevant(null, undefined)).toBe(true);
  });
});

/** Temperature units. climateTemp is Celsius on disk and on the wire in every
 *  case — these helpers only decide what the user reads and types. */

const withSettings = (over: Partial<AppSettings>): AppSettings => ({
  ...DEFAULT_SETTINGS,
  ...over,
});

describe("resolveTempUnit", () => {
  it("infers Fahrenheit for the US and Celsius everywhere else", () => {
    expect(resolveTempUnit(withSettings({ region: 3 }))).toBe("F");
    expect(resolveTempUnit(withSettings({ region: 1 }))).toBe("C");
    expect(resolveTempUnit(withSettings({ region: 2 }))).toBe("C");
    expect(resolveTempUnit(withSettings({ region: 5 }))).toBe("C");
  });

  it("defaults a fresh install to Celsius", () => {
    expect(resolveTempUnit(DEFAULT_SETTINGS)).toBe("C");
  });

  it("lets an explicit choice beat the region", () => {
    expect(resolveTempUnit(withSettings({ region: 3, tempUnit: "C" }))).toBe("C");
    expect(resolveTempUnit(withSettings({ region: 1, tempUnit: "F" }))).toBe("F");
  });
});

describe("toCanonicalC", () => {
  it("passes Celsius through on the 0.5 grid", () => {
    expect(toCanonicalC(21, "C")).toBe(21);
    expect(toCanonicalC(22.5, "C")).toBe(22.5);
    // Off-grid entry snaps rather than reaching the proxy as 22.3.
    expect(toCanonicalC(22.3, "C")).toBe(22.5);
  });

  it("converts Fahrenheit to Celsius", () => {
    expect(toCanonicalC(70, "F")).toBe(21);
    expect(toCanonicalC(72, "F")).toBe(22);
  });

  it("clamps to the proxy's 14–30°C validation in both units", () => {
    expect(toCanonicalC(5, "C")).toBe(14);
    expect(toCanonicalC(99, "C")).toBe(30);
    // 40°F is 4.4°C and 120°F is 48.9°C — both well outside.
    expect(toCanonicalC(40, "F")).toBe(14);
    expect(toCanonicalC(120, "F")).toBe(30);
  });

  it("falls back to the default rather than storing NaN", () => {
    expect(toCanonicalC(NaN, "C")).toBe(DEFAULT_SETTINGS.climateTemp);
    expect(toCanonicalC(NaN, "F")).toBe(DEFAULT_SETTINGS.climateTemp);
  });
});

describe("temperature round-tripping", () => {
  it("returns every whole Fahrenheit value in range unchanged", () => {
    // The 0.5°C storage grid must not drift a user's F setting: a 1°F step is
    // 0.56°C, wider than the 0.25°C worst-case snapping error.
    const { min, max } = tempBounds("F");
    for (let f = min; f <= max; f++) {
      expect(fromCanonicalC(toCanonicalC(f, "F"), "F")).toBe(f);
    }
  });

  it("returns every half-degree Celsius value in range unchanged", () => {
    for (let c = 14; c <= 30; c += 0.5) {
      expect(fromCanonicalC(toCanonicalC(c, "C"), "C")).toBe(c);
    }
  });

  it("keeps Fahrenheit bounds strictly inside the Celsius ones", () => {
    // 14°C is 57.2°F, so entering the F minimum must not clamp up to 58 again.
    const { min, max } = tempBounds("F");
    expect(min).toBe(58);
    expect(max).toBe(86);
    expect(toCanonicalC(min, "F")).toBeGreaterThanOrEqual(14);
    expect(toCanonicalC(max, "F")).toBeLessThanOrEqual(30);
  });
});

describe("tempFieldState", () => {
  it("describes the Celsius field exactly as the pre-toggle markup did", () => {
    expect(tempFieldState(21, "C")).toEqual({
      value: "21",
      min: "14",
      max: "30",
      step: "0.5",
      label: "Climate target temperature (°C)",
    });
  });

  it("moves the value, bounds, step and label together for Fahrenheit", () => {
    expect(tempFieldState(21, "F")).toEqual({
      value: "70",
      min: "58",
      max: "86",
      step: "1",
      label: "Climate target temperature (°F)",
    });
  });

  it("keeps the value within the bounds it ships with", () => {
    // The failure this guards: a Fahrenheit value left against Celsius bounds,
    // where the browser clamps 70 down to 30 on the user's behalf.
    for (const unit of ["C", "F"] as const) {
      for (let c = 14; c <= 30; c += 0.5) {
        const f = tempFieldState(c, unit);
        expect(Number(f.value)).toBeGreaterThanOrEqual(Number(f.min));
        expect(Number(f.value)).toBeLessThanOrEqual(Number(f.max));
      }
    }
  });
});

describe("stepping the climate target in Fahrenheit", () => {
  // The stored value is Celsius on a 0.5 grid; the F field steps in whole
  // degrees. A 1°F step is 0.56°C — only slightly wider than the 0.5°C grid —
  // so this is exactly where a stepper can start showing the same number twice
  // in a row, or a decimal that no car resolves. Walk the whole range.
  const { min, max } = tempBounds("F");
  const sweep = Array.from({ length: max - min + 1 }, (_, i) => min + i);

  it("steps in whole degrees, so the field can never show a decimal", () => {
    expect(tempStep("F")).toBe(1);
    for (const f of sweep) expect(Number.isInteger(f)).toBe(true);
  });

  it("never shows the same reading twice — every °F is a distinct target", () => {
    // The failure this rules out: two adjacent F readings snapping to the same
    // 0.5°C, so pressing + appears to do nothing after a save/reload.
    const stored = sweep.map((f) => toCanonicalC(f, "F"));
    expect(new Set(stored).size).toBe(sweep.length);
    for (let i = 1; i < stored.length; i++) {
      expect(stored[i]).toBeGreaterThan(stored[i - 1]);
    }
  });

  it("survives the round trip through 0.5°C storage at every step", () => {
    // Step to a value, save, reopen: the field must read back what was set.
    for (const f of sweep) {
      const field = tempFieldState(toCanonicalC(f, "F"), "F");
      expect(field.value).toBe(String(f));
    }
  });

  it("keeps the whole sweep inside the field's own bounds", () => {
    for (const f of sweep) {
      const c = toCanonicalC(f, "F");
      expect(c).toBeGreaterThanOrEqual(14);
      expect(c).toBeLessThanOrEqual(30);
      expect(fromCanonicalC(c, "F")).toBeGreaterThanOrEqual(min);
      expect(fromCanonicalC(c, "F")).toBeLessThanOrEqual(max);
    }
  });
});

describe("carKnownLimits", () => {
  const sent = { ac: 80, dc: 90, at: 1_000_000 };

  it("believes the car when it reports its own limits", () => {
    expect(carKnownLimits(undefined, { ac: 70, dc: 100 }, 0)).toEqual({
      ac: 70,
      dc: 100,
    });
  });

  it("believes a fresh send over a status that hasn't caught up", () => {
    // The car takes 30–90 s to apply; a poll inside that window still reports
    // the old values, and trusting it would re-raise the send button seconds
    // after a successful send.
    const now = sent.at + CHARGE_LIMITS_SETTLE_MS - 1;
    expect(carKnownLimits(sent, { ac: 50, dc: 50 }, now)).toEqual({
      ac: 80,
      dc: 90,
    });
  });

  it("hands authority back to the car once the send has settled", () => {
    // Otherwise a limit changed in the manufacturer's own app would be masked
    // forever by a stale send record.
    const now = sent.at + CHARGE_LIMITS_SETTLE_MS + 1;
    expect(carKnownLimits(sent, { ac: 50, dc: 50 }, now)).toEqual({
      ac: 50,
      dc: 50,
    });
  });

  it("trusts the last send FOREVER when the car reports nothing", () => {
    // Plenty of EVs never send charge_limit_ac/dc. There is no second source to
    // hand authority back to, so the settle window must not apply — ageing the
    // send out would leave the button permanently offered on a car that can
    // never satisfy it, greeting the user on every launch with an action they
    // have already taken. A partial report is no report.
    const aYearLater = sent.at + 365 * 24 * 3600_000;
    expect(carKnownLimits(sent, {}, aYearLater)).toEqual({ ac: 80, dc: 90 });
    expect(carKnownLimits(sent, { ac: 70, dc: null }, aYearLater)).toEqual({
      ac: 80,
      dc: 90,
    });
    // Which is the whole point: the button stays down until the form moves.
    expect(limitsNeedSending(80, 90, carKnownLimits(sent, {}, aYearLater))).toBe(
      false,
    );
    expect(
      limitsNeedSending(80, 100, carKnownLimits(sent, {}, aYearLater)),
    ).toBe(true);
  });

  it("admits it doesn't know when neither source has anything", () => {
    expect(carKnownLimits(undefined, {}, 0)).toBeNull();
    expect(carKnownLimits(undefined, { ac: 70 }, 0)).toBeNull();
  });
});

describe("limitsNeedSending", () => {
  it("offers the send only while the form and the car disagree", () => {
    expect(limitsNeedSending(80, 90, { ac: 80, dc: 90 })).toBe(false);
    expect(limitsNeedSending(90, 90, { ac: 80, dc: 90 })).toBe(true);
    expect(limitsNeedSending(80, 100, { ac: 80, dc: 90 })).toBe(true);
  });

  it("offers the send when nothing is known about the car", () => {
    // A car that doesn't report its limits and has never been sent any is the
    // one case where the user has no other way to find out.
    expect(limitsNeedSending(80, 90, null)).toBe(true);
  });
});

describe("formatTemp", () => {
  it("labels the value in the requested unit", () => {
    expect(formatTemp(21, "C")).toBe("21°C");
    expect(formatTemp(22.5, "C")).toBe("22.5°C");
    expect(formatTemp(21, "F")).toBe("70°F");
  });

  it("never shows a fractional Fahrenheit degree", () => {
    expect(formatTemp(22.5, "F")).toBe("73°F");
  });
});

// ---------------------------------------------------------------------------
// Multi-car: the picker's pure rules.

describe("vehicleLabel", () => {
  it("combines a nickname with the model", () => {
    expect(vehicleLabel({ id: "v1", name: "Daily", model: "IONIQ 5" })).toBe(
      "Daily (IONIQ 5)",
    );
  });

  it("does not repeat itself when the name IS the model", () => {
    expect(vehicleLabel({ id: "v1", name: "TUCSON", model: "TUCSON" })).toBe("TUCSON");
  });

  it("falls back through the fields the upstream may leave blank", () => {
    expect(vehicleLabel({ id: "v1", name: null, model: "TUCSON" })).toBe("TUCSON");
    expect(vehicleLabel({ id: "v1", name: "Daily", model: null })).toBe("Daily");
    // Never a blank row: the id is ugly but it identifies the entry.
    expect(vehicleLabel({ id: "v1", name: "  ", model: null })).toBe("v1");
    expect(vehicleLabel({ id: "v1" })).toBe("v1");
  });
});

describe("vehiclePickerVisible", () => {
  it("appears only when there is a choice to make", () => {
    expect(vehiclePickerVisible([{ id: "a" }, { id: "b" }])).toBe(true);
    expect(vehiclePickerVisible([{ id: "a" }])).toBe(false);
    expect(vehiclePickerVisible([])).toBe(false);
    // Older proxy: /vehicles never answered, so we know of no cars at all.
    expect(vehiclePickerVisible(undefined)).toBe(false);
  });
});

describe("resolveSelectedVehicle", () => {
  const two = [{ id: "a" }, { id: "b" }];

  it("keeps a saved car that is still on the account", () => {
    expect(resolveSelectedVehicle("b", two)).toBe("b");
  });

  it("pins the first car explicitly rather than leaving it unset", () => {
    // Upstream list order is not guaranteed stable between logins, so an
    // unset selection could silently switch cars on the user.
    expect(resolveSelectedVehicle(undefined, two)).toBe("a");
  });

  it("drops a car that is no longer on the account", () => {
    // Sold, or the credentials now point somewhere else. Sending it would 404.
    expect(resolveSelectedVehicle("sold-last-year", two)).toBe("a");
  });

  it("stores nothing for a single-car account or an older proxy", () => {
    // Keeps those requests byte-identical to pre-picker builds.
    expect(resolveSelectedVehicle("a", [{ id: "a" }])).toBeUndefined();
    expect(resolveSelectedVehicle("a", undefined)).toBeUndefined();
  });
});

describe("multi-car settings persistence", () => {
  it("survives a JSON round trip", () => {
    const saved: AppSettings = {
      ...DEFAULT_SETTINGS,
      selectedVehicleId: "v2",
      vehicles: [{ id: "v1", name: "Daily", model: "IONIQ 5", year: 2024 }],
    };
    const loaded = { ...DEFAULT_SETTINGS, ...JSON.parse(JSON.stringify(saved)) };
    expect(loaded.selectedVehicleId).toBe("v2");
    expect(loaded.vehicles?.[0].model).toBe("IONIQ 5");
  });

  it("loads settings saved before the picker existed", () => {
    // The merge-over-defaults in loadSettings is what makes the new fields
    // additive; an upgrading install must not come back configured-but-broken.
    const legacy = JSON.parse('{"username":"u","password":"p","region":1}');
    const loaded = { ...DEFAULT_SETTINGS, ...legacy };
    expect(loaded.selectedVehicleId).toBeUndefined();
    expect(vehiclePickerVisible(loaded.vehicles)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Distance units. From a real US tester: his EV reported miles and his petrol
// car kilometres on the SAME account, so the HUD changed units when he
// switched cars.

const us = (o: Partial<AppSettings> = {}): AppSettings =>
  ({ ...DEFAULT_SETTINGS, region: 3, ...o });
const eu = (o: Partial<AppSettings> = {}): AppSettings =>
  ({ ...DEFAULT_SETTINGS, region: 1, ...o });

describe("resolveDistanceUnit", () => {
  it("pins the USA to miles whatever the car said", () => {
    // The bug this exists for: two cars, two answers, one confused American.
    expect(resolveDistanceUnit(us(), "a", "mi")).toBe("mi");
    expect(resolveDistanceUnit(us(), "b", "km")).toBe("mi");
  });

  it("trusts the car in Europe, so UK accounts keep miles", () => {
    // Region 1 is "Europe" and contains both the UK and metric Europe, so the
    // region code alone cannot tell them apart. The car can.
    expect(resolveDistanceUnit(eu(), "a", "mi")).toBe("mi");
    expect(resolveDistanceUnit(eu(), "a", "km")).toBe("km");
  });

  it("settles Canada and Australia on km without asking the car", () => {
    const ca = { ...DEFAULT_SETTINGS, region: 2 };
    const au = { ...DEFAULT_SETTINGS, region: 5 };
    expect(resolveDistanceUnit(ca, "a", "mi")).toBe("km");
    expect(resolveDistanceUnit(au, "a", "mi")).toBe("km");
  });

  it("falls back to km when the car reported no unit at all", () => {
    expect(resolveDistanceUnit(eu(), "a", null)).toBe("km");
    expect(resolveDistanceUnit(eu(), "a", undefined)).toBe("km");
  });

  it("lets an explicit per-car choice overrule everything", () => {
    const s = us({ distanceUnits: { a: "km" } });
    expect(resolveDistanceUnit(s, "a", "mi")).toBe("km");
    // ...and only for that car.
    expect(resolveDistanceUnit(s, "b", "mi")).toBe("mi");
  });

  it("keys single-car accounts under the empty selector", () => {
    const s = eu({ distanceUnits: { "": "mi" } });
    expect(resolveDistanceUnit(s, undefined, "km")).toBe("mi");
  });
});

describe("convertDistance", () => {
  it("converts both ways, rounded to whole units", () => {
    expect(convertDistance(100, "km", "mi")).toBe(62);
    expect(convertDistance(62, "mi", "km")).toBe(100);
  });

  it("leaves a value alone when it is already in the target unit", () => {
    expect(convertDistance(317, "mi", "mi")).toBe(317);
  });

  it("refuses to convert from an unknown unit", () => {
    // Relabelling a number whose unit we never learned would turn "no
    // information" into a confident wrong answer.
    expect(convertDistance(317, null, "mi")).toBe(317);
    expect(convertDistance(317, undefined, "km")).toBe(317);
    expect(convertDistance(317, "furlongs", "km")).toBe(317);
  });

  it("survives a round trip at HUD precision", () => {
    expect(convertDistance(convertDistance(317, "mi", "km"), "km", "mi")).toBe(317);
  });
});

describe("normaliseStatusDistance", () => {
  it("converts every distance in the status as a set", () => {
    // range_unit covers all three; converting one and not the others would
    // put a PHEV's two halves in different units.
    const out = normaliseStatusDistance(
      { range_unit: "km", range_value: 100, fuel_range: 200, total_range: 300 },
      us(),
      "a",
    );
    expect(out).toEqual({
      range_unit: "mi",
      range_value: 62,
      fuel_range: 124,
      total_range: 186,
    });
  });

  it("leaves absent distances absent", () => {
    const out = normaliseStatusDistance(
      {
        range_unit: "km",
        range_value: 100,
        fuel_range: null,
        total_range: undefined,
      },
      us(),
      "a",
    );
    expect(out.fuel_range).toBeNull();
    expect(out.total_range).toBeUndefined();
  });

  it("returns the status untouched when no conversion is needed", () => {
    const input = { range_unit: "mi", range_value: 317 };
    expect(normaliseStatusDistance(input, us(), "a")).toBe(input);
  });

  it("returns the status untouched when the unit is unknown", () => {
    const input = { range_unit: null, range_value: 317 };
    expect(normaliseStatusDistance(input, us(), "a")).toBe(input);
  });

  it("gives both of the tester's cars the same unit", () => {
    // The whole point: one account, two cars, two reported units, one HUD.
    const s = us();
    const ev = normaliseStatusDistance({ range_unit: "mi", range_value: 200 }, s, "ev");
    const ice = normaliseStatusDistance({ range_unit: "km", range_value: 400 }, s, "ice");
    expect(ev.range_unit).toBe("mi");
    expect(ice.range_unit).toBe("mi");
    expect(ice.range_value).toBe(249);
  });
});

// ---------------------------------------------------------------------------
// Per-car powertrain memory. A tester saw charge limits offered on his petrol
// car: the account held ONE powertrain value, so switching cars either kept
// the old car's layout or fell back to the permissive default until the next
// status landed.

describe("powertrainFor", () => {
  it("remembers each car separately", () => {
    const s: AppSettings = {
      ...DEFAULT_SETTINGS,
      powertrains: {
        ev: { type: "EV", fuelOnly: false },
        ice: { type: "ICE", fuelOnly: true },
      },
    };
    expect(powertrainFor(s, "ev")).toEqual({ type: "EV", fuelOnly: false });
    expect(powertrainFor(s, "ice")).toEqual({ type: "ICE", fuelOnly: true });
    // Which is what makes the form correct the instant you switch, with no
    // wait for the new car's first status.
    const relevant = (id: string) => {
      const { type, fuelOnly } = powertrainFor(s, id);
      return chargeLimitsRelevant(type, fuelOnly);
    };
    expect(relevant("ev")).toBe(true);
    expect(relevant("ice")).toBe(false);
  });

  it("never lends one car's powertrain to another", () => {
    // The actual failure: an unknown car must fall through to the permissive
    // default, not inherit whatever was looked at last.
    const s: AppSettings = {
      ...DEFAULT_SETTINGS,
      lastPowertrain: "EV",
      lastPowertrainFuelOnly: false,
      powertrains: { ev: { type: "EV", fuelOnly: false } },
    };
    expect(powertrainFor(s, "ice")).toEqual({
      type: undefined,
      fuelOnly: undefined,
    });
  });

  it("keeps pre-multi-car installs right on their single car", () => {
    // No selector, no map: the legacy fields still describe the one car.
    const s: AppSettings = {
      ...DEFAULT_SETTINGS,
      lastPowertrain: "ICE",
      lastPowertrainFuelOnly: true,
    };
    expect(powertrainFor(s, undefined)).toEqual({
      type: "ICE",
      fuelOnly: true,
    });
  });

  it("prefers the per-car entry over the legacy fields", () => {
    const s: AppSettings = {
      ...DEFAULT_SETTINGS,
      lastPowertrain: "EV",
      lastPowertrainFuelOnly: false,
      powertrains: { "": { type: "ICE", fuelOnly: true } },
    };
    expect(powertrainFor(s, undefined)).toEqual({
      type: "ICE",
      fuelOnly: true,
    });
  });
});
