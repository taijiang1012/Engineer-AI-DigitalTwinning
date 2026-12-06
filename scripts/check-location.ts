import assert from "node:assert/strict";
import {
  LocationTracker,
  accuracyArea,
  type LocationState,
} from "../src/phase1/location";
let success: PositionCallback = () => {},
  failure: PositionErrorCallback = () => {},
  starts = 0;
const cleared: number[] = [],
  states: LocationState[] = [];
let options: PositionOptions | undefined;
const provider = {
  watchPosition: (
    ok: PositionCallback,
    bad: PositionErrorCallback | null | undefined,
    opts?: PositionOptions,
  ) => {
    starts++;
    success = ok;
    failure = bad!;
    options = opts;
    return 0;
  },
  clearWatch: (id: number) => {
    cleared.push(id);
  },
};
const tracker = new LocationTracker(provider, true, (s) => states.push(s));
assert.equal(starts, 0, "Construction must not request permission");
tracker.start();
assert.equal(states.at(-1)!.status, "locating");
assert.equal(options?.enableHighAccuracy, true);
const fix = {
  coords: { longitude: -83.7357, latitude: 42.2899, accuracy: 35 },
  timestamp: 1234,
} as GeolocationPosition;
success(fix);
assert.equal(states.at(-1)!.status, "tracking");
assert.equal(states.at(-1)!.fix?.accuracy, 35);
const stale = success;
tracker.stop();
assert.deepEqual(cleared, [0]);
const count = states.length;
stale(fix);
assert.equal(
  states.length,
  count,
  "Stopped requests must ignore late callbacks",
);
tracker.start();
failure({ code: 1 } as GeolocationPositionError);
assert.equal(states.at(-1)!.status, "error");
assert.match(states.at(-1)!.message, /权限/);
assert.equal(states.at(-1)!.fix, null);
assert.equal(cleared.length, 2);
tracker.start();
failure({ code: 3 } as GeolocationPositionError);
assert.match(states.at(-1)!.message, /超时/);
tracker.start();
const beforeDispose = states.length;
const last = success;
tracker.dispose();
last(fix);
assert.equal(states.length, beforeDispose);
assert.equal(cleared.length, 4);
new LocationTracker(undefined, true, (s) => states.push(s)).start();
assert.match(states.at(-1)!.message, /不支持/);
const before = starts;
new LocationTracker(provider, false, (s) => states.push(s)).start();
assert.equal(starts, before);
assert.match(states.at(-1)!.message, /HTTPS/);
const area = accuracyArea({
  longitude: -83.7357,
  latitude: 42.2899,
  accuracy: 35,
  timestamp: 1234,
});
const ring = area.geometry.coordinates[0];
assert.equal(ring.length, 65);
assert.deepEqual(ring[0], ring.at(-1));
const rad = (n: number) => (n * Math.PI) / 180;
for (const [lon, lat] of ring) {
  const dlat = rad(lat - fix.coords.latitude),
    dlon = rad(lon - fix.coords.longitude);
  const a =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(rad(lat)) *
      Math.cos(rad(fix.coords.latitude)) *
      Math.sin(dlon / 2) ** 2;
  const distance = 2 * 6371008.8 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  assert.ok(Math.abs(distance - 35) < 0.01);
}
const syncClear: number[] = [];
new LocationTracker(
  {
    watchPosition: (_ok, bad) => {
      bad!({ code: 1 } as GeolocationPositionError);
      return 42;
    },
    clearWatch: (id) => {
      syncClear.push(id);
    },
  },
  true,
  () => {},
).start();
assert.deepEqual(syncClear, [42]);
console.log(
  "PASS: user-initiated permission request, live fixes, denied/timeout/unsupported/insecure states, watch ID zero, unmount cleanup, ignored stale callbacks, synchronous errors and geodesic accuracy radius.",
);
