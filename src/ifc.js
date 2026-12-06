// IFC4 coordination export: simplified solids, not an as-built or certified BIM.
export function makeIfc(bridge) {
  let lines = [],
    n = 0;
  const add = (s) => {
    lines.push(`#${++n}=${s};`);
    return "#" + n;
  };
  const str = (s) =>
    "'" +
    String(s)
      .replaceAll("'", "''")
      .replace(/[^\x20-\x7E]/g, "") +
    "'";
  const guid = () => {
    const chars =
      "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
    return (
      "0" +
      Array.from(
        crypto.getRandomValues(new Uint8Array(21)),
        (x) => chars[x % 64],
      ).join("")
    );
  };
  const origin = add("IFCCARTESIANPOINT((0.,0.,0.))"),
    z = add("IFCDIRECTION((0.,0.,1.))"),
    x = add("IFCDIRECTION((1.,0.,0.))"),
    axis = add(`IFCAXIS2PLACEMENT3D(${origin},${z},${x})`),
    ctx = add(
      `IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.00001,${axis},$)`,
    ),
    unit = add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"),
    units = add(`IFCUNITASSIGNMENT((${unit}))`),
    project = add(
      `IFCPROJECT('${guid()}',$,'SmartBridge illustrative export','Demo geometry only; not surveyed or certified.',$,$,$,(${ctx}),${units})`,
    ),
    placement = add(`IFCLOCALPLACEMENT($,${axis})`),
    site = add(
      `IFCSITE('${guid()}',$,${str(bridge.name)},'Illustrative bridge coordination geometry',$,${placement},$,$,.ELEMENT.,$,$,$,$,$)`,
    );
  add(`IFCRELAGGREGATES('${guid()}',$,$,$,${project},(${site}))`);
  const p2 = add("IFCCARTESIANPOINT((0.,0.))"),
    a2 = add(`IFCAXIS2PLACEMENT2D(${p2},$)`),
    els = [];
  const defs = [
    [
      "Deck slab",
      30,
      5,
      (bridge.parts?.["Deck slab"]?.thickness || 250) / 1000,
      0,
      0,
      4,
    ],
    ["Pier 1", 0.75, 3.5, 3.8, -7, 0, 0],
    ["Pier 2", 0.75, 3.5, 3.8, 7, 0, 0],
    ["Abutment 1", 1.5, 6, 4.4, -14, 0, 0],
    ["Abutment 2", 1.5, 6, 4.4, 14, 0, 0],
  ];
  for (const [name, w, d, h, px, py, pz] of defs) {
    const point = add(
        `IFCCARTESIANPOINT((${px.toFixed(4)},${py.toFixed(4)},${pz.toFixed(4)}))`,
      ),
      pos = add(`IFCAXIS2PLACEMENT3D(${point},${z},${x})`),
      profile = add(
        `IFCRECTANGLEPROFILEDEF(.AREA.,$,${a2},${w.toFixed(4)},${d.toFixed(4)})`,
      ),
      solid = add(
        `IFCEXTRUDEDAREASOLID(${profile},${pos},${z},${h.toFixed(4)})`,
      ),
      shape = add(
        `IFCSHAPEREPRESENTATION(${ctx},'Body','SweptSolid',(${solid}))`,
      ),
      rep = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`),
      element = add(
        `IFCBUILDINGELEMENTPROXY('${guid()}',$,${str(name)},'Simplified demo solid; engineering parameters are illustrative',$,${placement},${rep},$,.NOTDEFINED.)`,
      );
    els.push(element);
  }
  add(
    `IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${els.join(",")}),${site})`,
  );
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]','Illustrative SmartBridge geometry; not a certified bridge model'),'2;1');\nFILE_NAME('smartbridge-demo.ifc','${new Date().toISOString()}',('SmartBridge'),('Demo'),'SmartBridge 3','SmartBridge','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
