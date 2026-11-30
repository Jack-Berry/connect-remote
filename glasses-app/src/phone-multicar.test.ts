/**
 * @vitest-environment happy-dom
 */
/** The car picker, end to end through the real phone UI.
 *
 *  Unlike every other test here this one boots `main.ts` itself against the
 *  real `index.html`, because the picker's failure modes live in the wiring
 *  rather than in any one pure function: the list is fetched in one handler,
 *  stored in another and re-rendered from a third. It earned its keep on the
 *  first run by catching exactly that — `persistForm`'s username-change wipe
 *  deleting the list Test connection had just fetched, because the first
 *  successful test always looks like a username change (the saved username is
 *  still empty). Both halves passed their own unit tests.
 *
 *  Harness notes: happy-dom has no `Option` constructor (the app uses it for
 *  the region select too), and the bridge gate never sees a ready host, so
 *  bridge STORAGE always refuses — auto-save reports failure here by design
 *  and persistence itself is not observable. What is observable, and what
 *  this file asserts, is the DOM and the request bodies. */

import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it, vi } from "vitest";

import type { VehicleInfo } from "./api";

const requests: { url: string; body: any }[] = [];
/** Captured once, at the source, so an assertion about the FIRST status fetch
 *  can't be invalidated by a later test clearing the shared log. */
let firstStatusBody: any;

const GARAGE: VehicleInfo[] = [
  { id: "fake-1", name: "Test Car", model: "GV70", year: 2024 },
  { id: "fake-2", name: "Runabout", model: "TUCSON", year: 2021 },
];

function fakeProxy(url: string, init?: any): Response {
  const body = init?.body ? JSON.parse(init.body) : null;
  requests.push({ url: String(url), body });
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), { status: 200 });
  if (url.endsWith("/healthz")) return json({ ok: true });
  if (url.endsWith("/vehicles")) return json({ vehicles: GARAGE });
  if (url.endsWith("/status")) {
    firstStatusBody ??= body;
    // The second car is fuel-only, so a mis-threaded id shows up as the wrong
    // powertrain rather than as a silent no-op.
    const fuel = body?.credentials?.vehicle_id === "fake-2";
    return json({
      powertrain: fuel ? "HEV" : "EV",
      soc_percent: fuel ? null : 82,
      fuel_level_percent: fuel ? 62 : null,
      locked: true,
      vehicle_name: fuel ? "Runabout" : "Test Car",
      vehicle_count: GARAGE.length,
    });
  }
  return json({});
}

const $ = (id: string) => document.getElementById(id) as any;

/** Typing, not assignment: the app's dirty tracking listens for real input
 *  events, and a programmatic `.value` would leave the form looking pristine
 *  (which lets a late re-hydrate overwrite it). */
function type(id: string, value: string) {
  $(id).value = value;
  $(id).dispatchEvent(new Event("input", { bubbles: true }));
}

const lastStatusRequest = () =>
  [...requests].reverse().find((r) => r.url.endsWith("/status"));

beforeAll(async () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf-8");
  document.body.innerHTML = html
    .replace(/[\s\S]*?<body[^>]*>/, "")
    .replace(/<\/body>[\s\S]*/, "")
    // The page's own module tag — happy-dom refuses to load it and the import
    // below is what actually boots the app. Dropping it keeps the run quiet.
    .replace(/<script[\s\S]*?<\/script>/g, "");
  (globalThis as any).fetch = vi.fn(async (url: string, init?: any) =>
    fakeProxy(String(url), init),
  );
  (globalThis as any).Option = function (text: string, value: string) {
    const o = document.createElement("option");
    o.text = text;
    o.value = value;
    return o;
  };
  await import("./main");
  // Let the non-blocking bridge gate settle before touching the form.
  await new Promise((r) => setTimeout(r, 50));
});

const tabs = () => [...$("car-tabs").querySelectorAll("button")] as any[];

describe("phone car switcher", () => {
  it("stays hidden until the account is known to hold two cars", () => {
    expect($("car-picker").hidden).toBe(true);
    expect(tabs().length).toBe(0);
  });

  it("appears after a plain Save, with no Test connection", async () => {
    // Test connection is a diagnostic, not a step the user should have to
    // discover: filling in an account and saving it is the whole setup, and
    // the switcher has to be there when that finishes.
    type("acct-username", "u");
    type("acct-password", "p");
    $("save-btn").click();

    await vi.waitFor(() => expect($("car-picker").hidden).toBe(false));
    expect(tabs().map((t) => t.dataset.vehicle)).toEqual(["fake-1", "fake-2"]);
  });

  it("sent no selector on the very first status fetch", () => {
    // Nothing had been chosen yet, so the proxy picks — byte-identical to how
    // a single-car account and every pre-picker build behave.
    expect(firstStatusBody.credentials.vehicle_id).toBeUndefined();
  });

  it("does not re-ask for the car list once it has one", async () => {
    // `[]` and a populated list both mean "we asked"; only a missing list
    // should trigger a fetch, or every poll would re-list the account.
    requests.length = 0;
    tabs()[1].click();
    await vi.waitFor(() => expect(lastStatusRequest()).toBeDefined());
    expect(requests.filter((r) => r.url.endsWith("/vehicles"))).toEqual([]);
    tabs()[0].click();
    await vi.waitFor(() =>
      expect(lastStatusRequest()!.body.credentials.vehicle_id).toBe("fake-1"),
    );
  });

  it("stays populated after Test connection too", async () => {
    $("test-btn").click();

    await vi.waitFor(() => expect($("car-picker").hidden).toBe(false));
    expect(tabs().map((t) => [t.dataset.vehicle, t.textContent])).toEqual([
      ["fake-1", "Test Car (GV70)"],
      ["fake-2", "Runabout (TUCSON)"],
    ]);
    // Pinned explicitly rather than left to upstream list order, which is not
    // guaranteed stable between logins.
    expect($("car-vehicle").value).toBe("fake-1");
    expect(tabs().map((t) => t.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  });

  it("threads the pinned car into requests once one is known", () => {
    expect(lastStatusRequest()!.body.credentials.vehicle_id).toBe("fake-1");
  });

  it("switches on tap, with no Save", async () => {
    // The whole point of the tabs: which car you are looking at is a view
    // control, not a preference to be committed later.
    requests.length = 0;
    tabs()[1].click();

    await vi.waitFor(() => expect(lastStatusRequest()).toBeDefined());
    expect(lastStatusRequest()!.body.credentials.vehicle_id).toBe("fake-2");
    expect(tabs().map((t) => t.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  });

  it("keeps the switcher populated across the switch", () => {
    // The regression this file exists for: a wipe here would empty the tabs
    // and silently drop the user back onto the account's first car.
    expect($("car-picker").hidden).toBe(false);
    expect(tabs().length).toBe(2);
    expect($("car-vehicle").value).toBe("fake-2");
  });

  it("ignores a tap on the car already selected", async () => {
    requests.length = 0;
    tabs()[1].click();
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toEqual([]);
  });

  it("still switches when the account form has unsaved edits", async () => {
    // Switching writes one setting, never the whole form — so a half-typed
    // password must neither block the switch nor be quietly persisted.
    type("acct-password", "half-typed-new-password");
    requests.length = 0;
    tabs()[0].click();
    await vi.waitFor(() => expect(lastStatusRequest()).toBeDefined());
    expect(lastStatusRequest()!.body.credentials.vehicle_id).toBe("fake-1");
    // The credentials on the wire are still the SAVED ones, not the draft.
    expect(lastStatusRequest()!.body.credentials.password).toBe("p");
  });
});
