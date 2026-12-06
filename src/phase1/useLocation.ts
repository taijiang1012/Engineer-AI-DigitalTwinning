import { useEffect, useMemo, useState } from "react";
import { idleLocation, LocationTracker } from "./location";
export function useLocation() {
  const [state, setState] = useState(idleLocation);
  const tracker = useMemo(
    () =>
      new LocationTracker(
        typeof navigator === "undefined" ? undefined : navigator.geolocation,
        typeof window !== "undefined" && window.isSecureContext,
        setState,
      ),
    [],
  );
  useEffect(() => () => tracker.dispose(), [tracker]);
  return { ...state, start: () => tracker.start(), stop: () => tracker.stop() };
}
