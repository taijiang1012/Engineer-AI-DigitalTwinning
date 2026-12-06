import { writeFileSync } from "node:fs";
import { suppliedEvents } from "../src/live/synthetic";
// Canonical wire envelope for the Python stub; original source events remain intact.
writeFileSync(
  "data/synthetic/normalized_events.json",
  JSON.stringify(
    suppliedEvents("job-demo-0001", "2026-11-15T15:00:00.000Z"),
    null,
    2,
  ) + "\n",
);
