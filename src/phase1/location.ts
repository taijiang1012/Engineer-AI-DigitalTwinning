export type LocationFix = {
  longitude: number;
  latitude: number;
  accuracy: number;
  timestamp: number;
};
export type LocationState = {
  status: "idle" | "locating" | "tracking" | "error";
  fix: LocationFix | null;
  message: string;
};
export const idleLocation: LocationState = {
  status: "idle",
  fix: null,
  message: "",
};
export const locationError = (code: number) =>
  code === 1
    ? "未获定位权限。请在浏览器的网站设置中允许位置访问，再重试。"
    : code === 3
      ? "定位超时。请检查设备定位服务与网络后重试。"
      : "暂时无法取得位置。请检查设备定位服务后重试。";
/** No storage, network calls or automatic permission request. */
export class LocationTracker {
  private watch: number | undefined;
  private generation = 0;
  constructor(
    private provider:
      | Pick<Geolocation, "watchPosition" | "clearWatch">
      | undefined,
    private secure: boolean,
    private change: (state: LocationState) => void,
  ) {}
  start() {
    this.clear();
    const generation = this.generation;
    const fail = (message: string) => {
      if (generation !== this.generation) return;
      this.clear();
      this.change({ status: "error", fix: null, message });
    };
    if (!this.secure) {
      fail("定位需要 HTTPS 安全连接。");
      return;
    }
    if (!this.provider) {
      fail("当前浏览器不支持定位，请使用支持位置服务的浏览器。");
      return;
    }
    this.change({
      status: "locating",
      fix: null,
      message: "正在获取你的位置…",
    });
    try {
      this.watch = this.provider.watchPosition(
        (position) => {
          if (generation !== this.generation) return;
          const { longitude, latitude, accuracy } = position.coords;
          if (
            !Number.isFinite(longitude) ||
            !Number.isFinite(latitude) ||
            !Number.isFinite(accuracy) ||
            Math.abs(latitude) > 90 ||
            Math.abs(longitude) > 180 ||
            accuracy < 0
          ) {
            fail(locationError(2));
            return;
          }
          this.change({
            status: "tracking",
            fix: {
              longitude,
              latitude,
              accuracy,
              timestamp: position.timestamp,
            },
            message: "",
          });
        },
        (error) => fail(locationError(error.code)),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 },
      );
      // Defensive handling for a provider that invokes its callback synchronously.
      if (generation !== this.generation && this.watch !== undefined) {
        this.provider.clearWatch(this.watch);
        this.watch = undefined;
      }
    } catch {
      fail("无法启动定位。请检查浏览器权限与设备定位服务。");
    }
  }
  private clear() {
    this.generation++;
    if (this.watch !== undefined) {
      this.provider?.clearWatch(this.watch);
      this.watch = undefined;
    }
  }
  stop() {
    this.clear();
    this.change(idleLocation);
  }
  dispose() {
    this.clear();
  }
}
export function accuracyArea(fix: LocationFix) {
  const radius = Math.min(fix.accuracy, Math.PI * 6371008.8) / 6371008.8;
  const lat = (fix.latitude * Math.PI) / 180,
    lon = (fix.longitude * Math.PI) / 180;
  const coordinates: number[][] = [];
  for (let i = 0; i <= 64; i++) {
    const bearing = (i / 64) * Math.PI * 2;
    const y = Math.asin(
      Math.max(
        -1,
        Math.min(
          1,
          Math.sin(lat) * Math.cos(radius) +
            Math.cos(lat) * Math.sin(radius) * Math.cos(bearing),
        ),
      ),
    );
    const x =
      lon +
      Math.atan2(
        Math.sin(bearing) * Math.sin(radius) * Math.cos(lat),
        Math.cos(radius) - Math.sin(lat) * Math.sin(y),
      );
    coordinates.push([
      (((x * 180) / Math.PI + 540) % 360) - 180,
      (y * 180) / Math.PI,
    ]);
  }
  coordinates[64] = [...coordinates[0]];
  return {
    type: "Feature" as const,
    properties: { accuracy: fix.accuracy },
    geometry: { type: "Polygon" as const, coordinates: [coordinates] },
  };
}
