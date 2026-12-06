export function filterBridges(
  bridges,
  { status = "all", query = "", region = "all" } = {},
) {
  return bridges.filter(
    (b) =>
      (status === "all" ||
        (status === "models" && b.hasModel) ||
        b.status === status) &&
      (!query ||
        (b.name + " " + b.id + " " + b.type)
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (region === "all" ||
        (region === "west" && b.coordinates[0] < -83.73) ||
        (region === "east" && b.coordinates[0] >= -83.73)),
  );
}
export function download(text, name, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function exportBridges(bridges, format) {
  if (format === "geojson") {
    download(
      JSON.stringify(
        {
          type: "FeatureCollection",
          features: bridges.map((b) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: b.coordinates },
            properties: {
              ...b,
              coordinates: undefined,
              illustrativeEngineeringData: true,
            },
          })),
        },
        null,
        2,
      ),
      "smartbridge-bridges.geojson",
      "application/geo+json",
    );
  } else {
    const cols = [
      "id",
      "name",
      "longitude",
      "latitude",
      "status",
      "condition",
      "inspection",
      "load",
      "sensor",
      "alerts",
      "hasModel",
      "type",
      "length",
      "year",
      "version",
      "engineering_data",
    ];
    const safe = (v) => {
      const s = String(v ?? "");
      return (
        '"' +
        (/^[=+\-@\t\r]/.test(s) ? "'" : "") +
        s.replaceAll('"', '""') +
        '"'
      );
    };
    const rows = bridges.map((b) => [
      b.id,
      b.name,
      ...b.coordinates,
      b.status,
      b.condition,
      b.inspection,
      b.load,
      b.sensor,
      b.alerts,
      b.hasModel,
      b.type,
      b.length,
      b.year,
      b.version,
      "Illustrative",
    ]);
    download(
      "\ufeff" + [cols, ...rows].map((r) => r.map(safe).join(",")).join("\r\n"),
      "smartbridge-bridges.csv",
      "text/csv;charset=utf-8",
    );
  }
}
export function validateChange(prompt) {
  const thickness = prompt.match(/(\d+(?:\.\d+)?)\s*(mm|毫米)/i),
    material = prompt.match(/\b(C\d{2}|S\d{3})\b/i);
  if (thickness && (+thickness[1] < 100 || +thickness[1] > 1500))
    return {
      error:
        "Thickness is outside the demo range of 100–1500 mm. No change applied.",
    };
  if (
    material &&
    !/^(C(?:20|25|30|35|40|45|50|55|60)|S(?:235|275|355|460))$/i.test(
      material[1],
    )
  )
    return { error: "Unsupported demo material. Try C40, C50, or S355." };
  if (!thickness && !material)
    return { error: "Use an explicit value, such as “300 mm” or “C50”." };
  return {
    thickness: thickness ? +thickness[1] : undefined,
    material: material
      ? material[1].toUpperCase() +
        (material[1][0].toUpperCase() === "C" ? " concrete" : " steel")
      : undefined,
  };
}
