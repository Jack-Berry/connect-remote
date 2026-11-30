from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.providers.base import (
    AuthError,
    ProviderDataError,
    ReenrollRequired,
    UnknownVehicleError,
    UpstreamError,
    VehicleStatus,
)
from app.rate_limit import FailedAuthLimiter, ThrottleRegistry
from app.redact import REDACTED, redact
from app.session_cache import SessionCache, credentials_key

CREDS = {"username": "u", "password": "p", "pin": "1234", "region": 1, "brand": 3}
OTHER_CREDS = {**CREDS, "username": "someone-else"}
KIA_US_CREDS = {"username": "kia-u", "password": "kia-p", "pin": "5678", "region": 3, "brand": 1}


def body(**extra) -> dict:
    return {"credentials": CREDS, **extra}


def make_status(**kw) -> VehicleStatus:
    base = dict(
        soc_percent=80,
        range_value=310,
        range_unit="mi",
        locked=True,
        charging=False,
        climate_on=False,
        latitude=51.5072,
        longitude=-0.1276,
        location_last_updated=datetime(2026, 7, 7, 9, 30, tzinfo=timezone.utc),
        last_updated=datetime(2026, 7, 7, 12, 0, tzinfo=timezone.utc),
    )
    base.update(kw)
    return VehicleStatus(**base)


class FakeProvider:
    def __init__(self):
        self.status = make_status()
        self.fail = False
        self.fail_parse = False
        self.fail_auth = False
        self.fail_reenroll = False
        self.commands: list[str] = []
        # Every vehicle_id the app threaded down, in call order — proves the
        # selector reaches the provider rather than being dropped en route.
        self.seen_vehicle_ids: list[str | None] = []
        # Ids this fake claims to own; anything else raises like the real one.
        self.known_ids = ["v1", "v2"]
        self.vehicles = [
            {"id": "v1", "name": "Ioniq", "model": "IONIQ 5", "year": 2024},
            {"id": "v2", "name": None, "model": "TUCSON", "year": 2021},
        ]
        # Enrollment tracking
        self.enrollment_started = False
        self.enrollment_verified = False
        self.enrollment_fail_verify = False
        self.enrollment_expired = False

    def _check(self, vehicle_id=None):
        self.seen_vehicle_ids.append(vehicle_id)
        if vehicle_id is not None and vehicle_id not in self.known_ids:
            raise UnknownVehicleError("vehicle not found on this account")
        if self.fail_reenroll:
            raise ReenrollRequired("device enrollment required")
        if self.fail_auth:
            raise AuthError("bad credentials")
        if self.fail:
            raise UpstreamError("upstream down")
        if self.fail_parse:
            raise ProviderDataError("soc_percent: int_from_float")

    def get_cached_status(self, vehicle_id=None):
        self._check(vehicle_id)
        return self.status

    def force_refresh(self, vehicle_id=None):
        self._check(vehicle_id)
        return self.status

    def list_vehicles(self):
        if self.fail_reenroll:
            raise ReenrollRequired("device enrollment required")
        if self.fail_auth:
            raise AuthError("bad credentials")
        if self.fail:
            raise UpstreamError("upstream down")
        return self.vehicles

    def get_raw_fields(self, vehicle_id=None):
        # Like the real provider: never builds VehicleStatus, so a parse
        # failure (fail_parse) can't stop it — only auth/upstream failures.
        # ReenrollRequired fires from _prepare, which get_raw_fields calls too.
        self.seen_vehicle_ids.append(vehicle_id)
        if vehicle_id is not None and vehicle_id not in self.known_ids:
            raise UnknownVehicleError("vehicle not found on this account")
        if self.fail_reenroll:
            raise ReenrollRequired("device enrollment required")
        if self.fail_auth:
            raise AuthError("bad credentials")
        if self.fail:
            raise UpstreamError("upstream down")
        return {
            "fields": {
                "VIN": "KMTG341ABC1234567",
                "name": "Test Vehicle",
                "model": "GV70",
                "location_latitude": 51.5072,
                "location_longitude": -0.1276,
                "ev_battery_percentage": 74.5,
            },
            "raw": {"vehicleStatus": {"evStatus": {"batteryStatus": 74.5}}},
        }

    def lock(self, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append("lock")

    def unlock(self, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append("unlock")

    def set_climate(self, req, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append(f"climate:{req.on}:{req.temp}:{req.defrost}:{req.heating}")

    def set_charge_limits(self, ac, dc, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append(f"charge-limits:{ac}:{dc}")

    def start_charge(self, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append("charge:start")

    def stop_charge(self, vehicle_id=None):
        self._check(vehicle_id)
        self.commands.append("charge:stop")

    def start_enrollment(self, notify_type):
        if self.fail_auth:
            raise AuthError("bad credentials")
        if self.fail:
            raise UpstreamError("upstream down")
        self.enrollment_started = True
        return {
            "enrolled": False,
            "destinations": {
                "has_email": True,
                "has_sms": False,
                "email": "k***@example.com",
                "sms": None,
            },
        }

    def verify_enrollment(self, code):
        if self.enrollment_expired:
            raise ReenrollRequired("enrollment session expired")
        if self.enrollment_fail_verify:
            raise AuthError("wrong OTP code")
        if self.fail:
            raise UpstreamError("upstream down")
        self.enrollment_verified = True
        return {
            "device_token": {
                "access_token": "sid123",
                "refresh_token": "rm456",
                "device_id": "DEV-789",
                "valid_until": "2026-07-17T12:00:00+00:00",
            }
        }


class Factory:
    """Provider factory that records how often it was called — a second call
    for the same credentials means the session was evicted (or expired)."""

    def __init__(self):
        self.provider = FakeProvider()
        self.calls = 0

    def __call__(self, creds):
        self.calls += 1
        return self.provider


@pytest.fixture
def factory():
    return Factory()


@pytest.fixture
def provider(factory):
    return factory.provider


@pytest.fixture
def client(factory):
    app.state.cache = SessionCache(factory=factory, ttl_seconds=600)
    app.state.refresh_throttles = ThrottleRegistry(
        min_interval_seconds=900, daily_cap=20
    )
    app.state.enroll_throttles = ThrottleRegistry(
        min_interval_seconds=0, daily_cap=1000  # no throttle in most tests
    )
    app.state.failed_auth = FailedAuthLimiter()
    # Per-IP limits are covered by their own test; everywhere else they'd
    # trip on the shared in-memory counters as the suite hammers one "IP".
    app.state.limiter.enabled = False
    return TestClient(app)


# ---------------------------------------------------------------------------
# Credential validation


def test_status_requires_credentials(client):
    assert client.post("/status", json={}).status_code == 422


def test_status_rejects_blank_username_or_password(client):
    for field in ("username", "password"):
        r = client.post(
            "/status", json={"credentials": {**CREDS, field: ""}}
        )
        assert r.status_code == 422


def test_unknown_region_and_brand_are_422(client):
    assert (
        client.post("/status", json={"credentials": {**CREDS, "region": 99}}).status_code
        == 422
    )
    assert (
        client.post("/status", json={"credentials": {**CREDS, "brand": 9}}).status_code
        == 422
    )


def test_known_regions_and_brands_accepted(client):
    # The codes the app offers: EU=1 CA=2 US=3 AU=5; brands Kia=1 Hyundai=2
    # Genesis=3 — all verified against the lib's const module.
    for region in (1, 2, 3, 5):
        for brand in (1, 2, 3):
            r = client.post(
                "/status",
                json={"credentials": {**CREDS, "region": region, "brand": brand}},
            )
            assert r.status_code == 200, (region, brand)


# ---------------------------------------------------------------------------
# Status


def test_status_returns_vehicle_state(client):
    r = client.post("/status", json=body())
    assert r.status_code == 200
    payload = r.json()
    assert payload["soc_percent"] == 80
    assert payload["locked"] is True
    assert payload["stale"] is False
    assert payload["latitude"] == 51.5072
    assert payload["longitude"] == -0.1276
    # The car finder's staleness line ("parked 2h ago") reads this off /status;
    # it is a separate, older timestamp than last_updated.
    assert payload["location_last_updated"] == "2026-07-07T09:30:00Z"


def test_status_omits_location_timestamp_when_the_car_never_reported_one():
    """An older car (or an older upstream) yields null, not a bogus date —
    the glasses omit the staleness line rather than claiming a parking time."""
    status = make_status(location_last_updated=None)
    assert status.model_dump(mode="json")["location_last_updated"] is None


def test_status_carries_the_warning_keys_the_provider_computed(client, provider):
    """The array is proxy-owned and severity-ordered; the glasses render
    warnings[0] and nothing else, so order survives the wire verbatim."""
    provider.status = make_status(warnings=["brake_fluid_low", "washer_fluid_low"])
    payload = client.post("/status", json=body()).json()
    assert payload["warnings"] == ["brake_fluid_low", "washer_fluid_low"]


def test_status_warnings_default_to_empty_not_absent(client):
    """An empty array is the normal answer for a healthy — or simply
    unsupporting — car, and clients must never have to null-guard it."""
    assert client.post("/status", json=body()).json()["warnings"] == []


def test_status_serves_stale_cache_when_upstream_down(client, provider):
    client.post("/status", json=body())  # populate session last_known
    provider.fail = True
    r = client.post("/status", json=body())
    assert r.status_code == 200
    assert r.json()["stale"] is True


def test_stale_cache_never_carries_warnings_forward(client, provider):
    """A warning is a claim about the car RIGHT NOW. Re-serving a cached one
    could keep reporting a fault the owner dealt with an hour ago — and
    `stale: true` is itself the explanation for the empty array."""
    provider.status = make_status(warnings=["brake_fluid_low"])
    assert client.post("/status", json=body()).json()["warnings"] == ["brake_fluid_low"]
    provider.fail = True
    payload = client.post("/status", json=body()).json()
    assert payload["stale"] is True
    assert payload["warnings"] == []
    # The cached status itself is untouched — only the copy sent out is.
    assert provider.status.warnings == ["brake_fluid_low"]


def test_status_502_when_down_and_no_cache(client, provider):
    provider.fail = True
    assert client.post("/status", json=body()).status_code == 502


def test_stale_cache_is_per_account_not_global(client, factory, provider):
    client.post("/status", json=body())  # cache for CREDS only
    provider.fail = True
    # A different account has no last_known to fall back on.
    r = client.post("/status", json={"credentials": OTHER_CREDS})
    assert r.status_code == 502


# ---------------------------------------------------------------------------
# Auth failures: 401 + session eviction


def test_auth_failure_is_401_and_evicts_session(client, factory, provider):
    client.post("/status", json=body())
    assert factory.calls == 1
    provider.fail_auth = True
    r = client.post("/status", json=body())
    assert r.status_code == 401
    assert "credentials" in r.json()["detail"]
    # Session was evicted: the next request builds a fresh provider.
    provider.fail_auth = False
    client.post("/status", json=body())
    assert factory.calls == 2


def test_auth_failure_on_command_is_401(client, provider):
    provider.fail_auth = True
    assert client.post("/lock", json=body()).status_code == 401


def test_session_reused_across_requests(client, factory):
    client.post("/status", json=body())
    client.post("/lock", json=body())
    client.post("/status", json=body())
    assert factory.calls == 1


def test_distinct_credentials_get_distinct_sessions(client, factory):
    client.post("/status", json=body())
    client.post("/status", json={"credentials": OTHER_CREDS})
    assert factory.calls == 2


# ---------------------------------------------------------------------------
# Float tolerance (LaxInt)

# Regression: the car reported ev_battery_percentage=74.5 and every /status
# 502'd with int_from_float. Any nominally-integer field can arrive as float.
def test_vehicle_status_accepts_floats_in_every_numeric_field():
    s = VehicleStatus(
        soc_percent=74.5,
        range_value=213.7,
        charge_eta_minutes=95.4,
        charge_limit_ac=80.0,
        charge_limit_dc=90.0,
        latitude=51,  # and ints where floats are expected
        longitude=0,
    )
    assert s.soc_percent == 74  # Python banker's rounding: 74.5 -> 74
    assert s.range_value == 214
    assert s.charge_eta_minutes == 95
    assert s.charge_limit_ac == 80
    assert s.charge_limit_dc == 90
    assert s.latitude == 51.0
    assert s.longitude == 0.0


def test_status_endpoint_serves_float_reported_values_as_ints(client, provider):
    provider.status = make_status(
        soc_percent=74.5,
        range_value=213.7,
        charge_eta_minutes=95.4,
        charge_limit_ac=80.0,
        charge_limit_dc=90.0,
    )
    r = client.post("/status", json=body())
    assert r.status_code == 200
    payload = r.json()
    assert payload["soc_percent"] == 74
    assert payload["range_value"] == 214
    assert payload["charge_eta_minutes"] == 95
    assert payload["charge_limit_ac"] == 80
    assert payload["charge_limit_dc"] == 90


# ---------------------------------------------------------------------------
# Parse failures

# A parse failure is our bug: it must surface as a 500 that says so — never
# as the 502 the apps translate to "service unreachable", and never masked
# by stale-cache serving.
def test_status_parse_failure_is_500_not_502_and_not_stale(client, provider):
    client.post("/status", json=body())  # populate last_known
    provider.fail_parse = True
    r = client.post("/status", json=body())
    assert r.status_code == 500
    assert "backend bug" in r.json()["detail"]
    assert "could not parse" in r.json()["detail"]


def test_refresh_parse_failure_is_500(client, provider):
    provider.fail_parse = True
    r = client.post("/refresh", json=body())
    assert r.status_code == 500
    assert "backend bug" in r.json()["detail"]


# ---------------------------------------------------------------------------
# Force-refresh throttling (per account)


def test_refresh_throttled_second_call(client):
    assert client.post("/refresh", json=body()).status_code == 200
    r = client.post("/refresh", json=body())
    assert r.status_code == 429
    assert "Retry-After" in r.headers


def test_refresh_throttle_is_per_account(client):
    assert client.post("/refresh", json=body()).status_code == 200
    r = client.post("/refresh", json={"credentials": OTHER_CREDS})
    assert r.status_code == 200


def test_refresh_daily_cap(client):
    app.state.refresh_throttles = ThrottleRegistry(
        min_interval_seconds=0, daily_cap=2
    )
    assert client.post("/refresh", json=body()).status_code == 200
    assert client.post("/refresh", json=body()).status_code == 200
    assert client.post("/refresh", json=body()).status_code == 429


def test_refresh_throttle_survives_session_eviction(client):
    # The throttle exists to stop runaway car wake-ups; the session cache
    # TTL (10 min) is shorter than the refresh interval (15 min), so the
    # throttle must be keyed independently of session lifetime.
    assert client.post("/refresh", json=body()).status_code == 200
    app.state.cache.evict(credentials_key("u", "p", "1234", 1, 3))
    assert client.post("/refresh", json=body()).status_code == 429


# ---------------------------------------------------------------------------
# Commands


def test_commands_fire_and_forget(client, provider):
    assert client.post("/lock", json=body()).status_code == 200
    assert client.post("/unlock", json=body()).status_code == 200
    r = client.post("/climate", json=body(on=True, temp=22.5, defrost=True))
    assert r.status_code == 200
    assert r.json()["sent"] is True
    assert client.post("/charge", json=body(on=True)).status_code == 200
    assert client.post("/charge", json=body(on=False)).status_code == 200
    assert client.post("/charge-limits", json=body(ac=80, dc=90)).status_code == 200
    assert provider.commands == [
        "lock",
        "unlock",
        "climate:True:22.5:True:False",
        "charge:start",
        "charge:stop",
        "charge-limits:80:90",
    ]


def test_climate_heating_passthrough(client, provider):
    r = client.post(
        "/climate", json=body(on=True, temp=21, defrost=False, heating=True)
    )
    assert r.status_code == 200
    assert provider.commands == ["climate:True:21.0:False:True"]


def test_charge_requires_on_field(client):
    assert client.post("/charge", json=body()).status_code == 422


def test_charge_limits_bounds(client):
    assert client.post("/charge-limits", json=body(ac=40, dc=90)).status_code == 422
    assert client.post("/charge-limits", json=body(ac=80)).status_code == 422


def test_climate_temp_bounds(client):
    assert client.post("/climate", json=body(on=True, temp=40)).status_code == 422


def test_command_upstream_error_is_502(client, provider):
    provider.fail = True
    assert client.post("/lock", json=body()).status_code == 502


# ---------------------------------------------------------------------------
# Debug fields


def test_debug_fields_requires_credentials(client):
    assert client.post("/debug/fields", json={}).status_code == 422


# The users who need this endpoint are the ones whose car we can't parse, so it
# must not touch VehicleStatus — and what it hands back gets pasted in public.
def test_debug_fields_works_when_status_cannot_parse(client, provider):
    provider.fail_parse = True
    r = client.post("/debug/fields", json=body())
    assert r.status_code == 200
    assert r.json()["fields"]["ev_battery_percentage"] == 74.5


def test_debug_fields_redacts_vin_location_and_nickname(client):
    r = client.post("/debug/fields", json=body())
    text = r.text
    assert "KMTG341ABC1234567" not in text
    assert "51.5072" not in text and "-0.1276" not in text
    assert "Test Vehicle" not in text
    # …while keeping the field names and the non-identifying values, which are
    # the reason to look at this at all.
    fields = r.json()["fields"]
    assert fields["VIN"] == REDACTED
    assert fields["location_latitude"] == REDACTED
    assert fields["model"] == "GV70"
    assert r.json()["raw"]["vehicleStatus"]["evStatus"]["batteryStatus"] == 74.5


def test_debug_fields_is_pretty_printed_for_a_browser(client):
    assert "\n  " in client.post("/debug/fields", json=body()).text


def test_debug_fields_upstream_error_is_502(client, provider):
    provider.fail = True
    assert client.post("/debug/fields", json=body()).status_code == 502


# ---------------------------------------------------------------------------
# healthz


def test_healthz_needs_no_credentials(client):
    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json()["ok"] is True


# ---------------------------------------------------------------------------
# Failed-auth limiter (per IP)


def test_five_auth_failures_block_the_ip(client, provider):
    provider.fail_auth = True
    for _ in range(5):
        assert client.post("/status", json=body()).status_code == 401
    # Even with now-valid credentials, the block answers before upstream.
    provider.fail_auth = False
    r = client.post("/status", json=body())
    assert r.status_code == 429
    assert "Retry-After" in r.headers
    assert "try again" in r.json()["detail"]
    # …and it covers every car endpoint, not just the one that tripped it.
    assert client.post("/lock", json=body()).status_code == 429


def test_auth_success_resets_the_failure_count(client, provider):
    provider.fail_auth = True
    for _ in range(4):
        client.post("/status", json=body())
    provider.fail_auth = False
    assert client.post("/status", json=body()).status_code == 200  # resets
    provider.fail_auth = True
    for _ in range(4):
        assert client.post("/status", json=body()).status_code == 401  # not 429


def test_failed_auth_block_is_per_ip(client, provider):
    provider.fail_auth = True
    for _ in range(5):
        client.post(
            "/status", json=body(), headers={"X-Forwarded-For": "203.0.113.9"}
        )
    assert (
        client.post(
            "/status", json=body(), headers={"X-Forwarded-For": "203.0.113.9"}
        ).status_code
        == 429
    )
    # A different client IP is unaffected.
    assert (
        client.post(
            "/status", json=body(), headers={"X-Forwarded-For": "198.51.100.7"}
        ).status_code
        == 401
    )


def test_failed_auth_block_does_not_extend_and_expires(monkeypatch):
    # Class-level with a fake clock: rejected checks inside the block must not
    # push the expiry out, and expiry wipes the failure record.
    now = [1000.0]
    monkeypatch.setattr("app.rate_limit.time.monotonic", lambda: now[0])
    limiter = FailedAuthLimiter(max_failures=5, window_seconds=900, block_seconds=900)
    for _ in range(5):
        limiter.record_failure("ip")
    assert limiter.check("ip") == (True, 901)
    now[0] += 800
    for _ in range(50):  # hammering while blocked…
        blocked, retry_after = limiter.check("ip")
        assert blocked
    assert retry_after == 101  # …never extends the block
    now[0] += 101
    assert limiter.check("ip") == (False, 0)  # expired
    limiter.record_failure("ip")  # old failures were wiped with the block:
    assert limiter.check("ip") == (False, 0)  # one new failure ≠ re-trip


# ---------------------------------------------------------------------------
# Per-IP rate limiting


def test_per_ip_rate_limit_general(client):
    app.state.limiter.enabled = True
    try:
        app.state.limiter.reset()
        for _ in range(30):
            assert client.get("/healthz").status_code == 200
        assert client.get("/healthz").status_code == 429
    finally:
        app.state.limiter.enabled = False
        app.state.limiter.reset()


def test_per_ip_rate_limit_stricter_on_refresh(client):
    app.state.limiter.enabled = True
    app.state.refresh_throttles = ThrottleRegistry(
        min_interval_seconds=0, daily_cap=1000
    )
    try:
        app.state.limiter.reset()
        for _ in range(5):
            assert client.post("/refresh", json=body()).status_code == 200
        assert client.post("/refresh", json=body()).status_code == 429
    finally:
        app.state.limiter.enabled = False
        app.state.limiter.reset()


# ---------------------------------------------------------------------------
# Redaction


def test_redact_catches_vin_shaped_values_under_unknown_keys():
    out = redact({"someNewField": "KMTG341ABC1234567", "trim": "Sport"})
    assert out == {"someNewField": REDACTED, "trim": "Sport"}


# A sensitive key takes its whole subtree with it — the real payload nests the
# coordinates two levels under "Location".
def test_redact_drops_nested_location_subtree():
    out = redact({"Location": {"GeoCoord": {"Latitude": 51.5072}}, "Speed": 30})
    assert out == {"Location": REDACTED, "Speed": 30}


# Caught against the real car's payload: substring matching redacted
# ev_driving_range and DrivingMode, because "dri-VIN-g" contains "vin", and
# GearPosition, because "position" looked like coordinates. All are exactly the
# fields a Hyundai/Kia reporter needs us to see.
def test_redact_keeps_fields_that_merely_look_sensitive():
    out = redact({
        "ev_driving_range": 213.7,
        "DrivingMode": 2,
        "GearPosition": 1,
        "Version": "ABCDEFGH123456789JK",  # 19 chars — a firmware string, not a VIN
    })
    assert out == {
        "ev_driving_range": 213.7,
        "DrivingMode": 2,
        "GearPosition": 1,
        "Version": "ABCDEFGH123456789JK",
    }


# ---------------------------------------------------------------------------
# Kia-US OTP enrollment (409, enrollment endpoints, limiter interaction)


def kia_body(**extra) -> dict:
    return {"credentials": KIA_US_CREDS, **extra}


def test_reenroll_required_is_409_not_401(client, provider):
    """Kia-US needing device enrollment returns 409, not 401."""
    provider.fail_reenroll = True
    r = client.post("/status", json=kia_body())
    assert r.status_code == 409
    assert "enrollment" in r.json()["detail"].lower()


def test_reenroll_does_not_trip_failed_auth_limiter(client, provider):
    """409 (re-enroll) must not count toward the 5-strike IP block."""
    provider.fail_reenroll = True
    for _ in range(10):  # well past the 5-failure limit
        r = client.post("/status", json=kia_body())
        assert r.status_code == 409  # never 429

    # A different account on the same IP should still work fine.
    provider.fail_reenroll = False
    r = client.post("/status", json=body())
    assert r.status_code == 200


def test_reenroll_evicts_session(client, factory, provider):
    """After a 409, the session is evicted so the next request with a
    device_token builds a fresh provider."""
    provider.fail_reenroll = True
    client.post("/status", json=kia_body())
    calls_before = factory.calls
    provider.fail_reenroll = False
    client.post("/status", json=kia_body())
    assert factory.calls > calls_before  # new provider was built


def test_reenroll_on_all_car_endpoints(client, provider):
    """Every car endpoint returns 409, not 401, for ReenrollRequired."""
    provider.fail_reenroll = True
    for path, extra in [
        ("/status", {}),
        ("/refresh", {}),
        ("/debug/fields", {}),
        ("/lock", {}),
        ("/unlock", {}),
        ("/climate", {"on": True}),
        ("/charge", {"on": True}),
        ("/charge-limits", {"ac": 80, "dc": 90}),
    ]:
        r = client.post(path, json=kia_body(**extra))
        assert r.status_code == 409, f"{path} returned {r.status_code}, expected 409"


def test_enroll_start_rejects_non_kia_us(client):
    """Enrollment endpoints return 400 for non-Kia-US credentials."""
    r = client.post("/kia-us/enroll/start", json=body(notify_type="EMAIL"))
    assert r.status_code == 400
    assert "Kia" in r.json()["detail"]


def test_enroll_start_accepts_canada_for_any_brand(client, provider):
    """Every Canadian brand shares KiaUvoApiCA, which asks for a device OTP."""
    for brand in (1, 2, 3):
        creds = {**CREDS, "region": 2, "brand": brand}
        r = client.post(
            "/kia-us/enroll/start",
            json={"credentials": creds, "notify_type": "EMAIL"},
        )
        assert r.status_code == 200, f"brand {brand}: {r.status_code}"


def test_enroll_start_returns_destinations(client, provider):
    """Enrollment start returns masked destinations for OTP delivery."""
    r = client.post(
        "/kia-us/enroll/start", json=kia_body(notify_type="EMAIL")
    )
    assert r.status_code == 200
    data = r.json()
    assert data["enrolled"] is False
    assert data["destinations"]["has_email"] is True
    assert data["destinations"]["email"] == "k***@example.com"
    assert provider.enrollment_started is True


def test_enroll_verify_returns_device_token(client, provider):
    """Enrollment verify returns a device_token without credentials."""
    r = client.post(
        "/kia-us/enroll/verify", json=kia_body(code="123456")
    )
    assert r.status_code == 200
    token = r.json()["device_token"]
    assert "device_id" in token
    assert "refresh_token" in token
    # Credentials must be stripped (QA point 1)
    assert "username" not in token
    assert "password" not in token
    assert "pin" not in token
    assert provider.enrollment_verified is True


def test_enroll_verify_wrong_code_is_401(client, provider):
    """A bad OTP code is a real auth failure → 401."""
    provider.enrollment_fail_verify = True
    r = client.post(
        "/kia-us/enroll/verify", json=kia_body(code="wrong")
    )
    assert r.status_code == 401


def test_enroll_verify_expired_session_is_409(client, provider):
    """If the enrollment session expired, verify returns 409 (not 502)
    with a message telling the client to restart enrollment."""
    provider.enrollment_expired = True
    r = client.post(
        "/kia-us/enroll/verify", json=kia_body(code="123456")
    )
    assert r.status_code == 409
    assert "restart" in r.json()["detail"].lower() or "expired" in r.json()["detail"].lower()


def test_enroll_verify_rejects_non_kia_us(client):
    r = client.post("/kia-us/enroll/verify", json=body(code="123456"))
    assert r.status_code == 400


def test_enroll_start_per_credential_throttle(client, provider):
    """Enrollment start is throttled per-credential (3/hour)."""
    app.state.enroll_throttles = ThrottleRegistry(
        min_interval_seconds=0, daily_cap=3
    )
    for _ in range(3):
        r = client.post(
            "/kia-us/enroll/start", json=kia_body(notify_type="EMAIL")
        )
        assert r.status_code == 200
    r = client.post(
        "/kia-us/enroll/start", json=kia_body(notify_type="EMAIL")
    )
    assert r.status_code == 429
    assert "enrollment" in r.json()["detail"].lower()
    # Reset for other tests
    app.state.enroll_throttles = ThrottleRegistry(
        min_interval_seconds=0, daily_cap=1000
    )


def test_device_token_field_is_optional_and_backward_compatible(client):
    """Existing requests without device_token still work (Genesis EU etc.)."""
    r = client.post("/status", json=body())
    assert r.status_code == 200
    # With an explicit null
    r = client.post(
        "/status",
        json={"credentials": {**CREDS, "device_token": None}},
    )
    assert r.status_code == 200


# ---------------------------------------------------------------------------
# Multi-car. The selector rides on credentials (like device_token) so every
# endpoint gets it for free; it must never leak into the session cache key.


def car(vehicle_id, **extra) -> dict:
    return {"credentials": {**CREDS, "vehicle_id": vehicle_id}, **extra}


def test_vehicles_lists_the_account(client, factory):
    r = client.post("/vehicles", json=body())
    assert r.status_code == 200
    assert r.json() == {
        "vehicles": [
            {"id": "v1", "name": "Ioniq", "model": "IONIQ 5", "year": 2024},
            {"id": "v2", "name": None, "model": "TUCSON", "year": 2021},
        ]
    }


def test_vehicles_response_carries_no_vin(client, factory):
    assert "VIN" not in client.post("/vehicles", json=body()).text.upper()


def test_vehicles_bad_credentials_is_401(client, factory):
    factory.provider.fail_auth = True
    assert client.post("/vehicles", json=body()).status_code == 401


def test_vehicles_upstream_error_is_502(client, factory):
    factory.provider.fail = True
    assert client.post("/vehicles", json=body()).status_code == 502


def test_selector_reaches_the_provider(client, factory):
    client.post("/status", json=car("v2"))
    assert factory.provider.seen_vehicle_ids == ["v2"]


def test_absent_selector_stays_none(client, factory):
    # Backward compatibility: an already-shipped app sends no vehicle_id and
    # the provider must see None (its "first vehicle" default), not "".
    client.post("/status", json=body())
    assert factory.provider.seen_vehicle_ids == [None]


def test_selector_reaches_every_command(client, factory):
    client.post("/lock", json=car("v2"))
    client.post("/unlock", json=car("v2"))
    client.post("/charge", json=car("v2", on=True))
    client.post("/charge-limits", json=car("v2", ac=80, dc=90))
    client.post("/climate", json=car("v2", on=True, temp=21))
    client.post("/debug/fields", json=car("v2"))
    assert factory.provider.seen_vehicle_ids == ["v2"] * 6


def test_unknown_vehicle_is_404_not_502(client, factory):
    # A sold car is the client's problem to fix (re-fetch the list), not an
    # upstream outage — and the app maps 502 to "service unreachable".
    r = client.post("/status", json=car("v9"))
    assert r.status_code == 404
    assert "refresh the car list" in r.json()["detail"]


def test_unknown_vehicle_detail_names_no_ids(client, factory):
    assert "v9" not in client.post("/status", json=car("v9")).json()["detail"]


def test_unknown_vehicle_on_a_command_is_404(client, factory):
    assert client.post("/lock", json=car("v9")).status_code == 404


def test_unknown_vehicle_does_not_evict_the_session(client, factory):
    # The login is perfectly good; only the id was wrong.
    client.post("/status", json=body())
    client.post("/status", json=car("v9"))
    client.post("/status", json=body())
    assert factory.calls == 1


def test_both_cars_share_one_login(client, factory):
    client.post("/status", json=car("v1"))
    client.post("/status", json=car("v2"))
    assert factory.calls == 1


def test_stale_status_is_not_served_across_cars(client, factory):
    # The bug this guards: one last_known per account would answer a question
    # about car B with car A's cached state — confidently wrong, and marked
    # `stale` as if it were about B.
    client.post("/status", json=car("v1"))
    factory.provider.fail = True
    assert client.post("/status", json=car("v2")).status_code == 502
    r = client.post("/status", json=car("v1"))
    assert r.status_code == 200 and r.json()["stale"] is True


def test_stale_slots_are_separate_for_selector_and_no_selector(client, factory):
    client.post("/status", json=body())
    factory.provider.fail = True
    assert client.post("/status", json=car("v2")).status_code == 502
    assert client.post("/status", json=body()).json()["stale"] is True


def test_vehicle_id_does_not_change_the_session_key(client, factory):
    from app.session_cache import credentials_key

    key = credentials_key(
        CREDS["username"], CREDS["password"], CREDS["pin"],
        CREDS["region"], CREDS["brand"],
    )
    client.post("/status", json=car("v2"))
    assert list(client.app.state.cache._sessions) == [key]


def test_status_reports_vehicle_name_and_count(client, factory):
    factory.provider.status = make_status(vehicle_name="Ioniq", vehicle_count=2)
    r = client.post("/status", json=car("v1")).json()
    assert (r["vehicle_name"], r["vehicle_count"]) == ("Ioniq", 2)


def test_status_without_vehicle_fields_still_validates(client, factory):
    # An older provider (or a single-car account) sends neither field.
    r = client.post("/status", json=body()).json()
    assert r["vehicle_name"] is None and r["vehicle_count"] is None
