// Facts read from the UIUC Hydrosystems Laboratory bridge drawings (95% submission,
// 22 May 2018, Stearn-Joglekar). Only the bridge sheets are used. Each value carries
// the sheet it came from so the offline agent can cite it and reviewers can check it.
// The PDF itself is NOT stored in this repository: it is the architect's copyright.

export const drawingSet = {
  title: "Civil Engineering Hydrosystems Laboratory — pedestrian suspension bridge",
  issuer: "Reifsteck Reid & Company Architects / Stearn-Joglekar (structural)",
  issue: "95% submission, 22 May 2018",
  sheets: {
    "S1.01": "Structural general notes (bridge cable notes)",
    "S1.04": "Bridge loading key, hanger loads, cable tension and displacement tables",
    "S2.07": "Bridge framing plans and sections",
    "S3.07": "Steel framing details (composite slab details)",
    "S4.03": "Bridge longitudinal and transverse sections",
  },
} as const;

/** Hanger grid lines from west (Hydrosystems) to east (Newmark), S1.04 / S4.03. */
export const hangerGrid = ["B.11", "B.10", "B.9", "B.8", "B.7", "B.6", "B.5", "B.4", "B.3", "B.2"] as const;
/** Hanger spacing, ft (S1.04 loading key: 8'-0" typical). Origin at midspan between B.7 and B.6. */
export const hangerX = [-36, -28, -20, -12, -4, 4, 12, 20, 28, 36];
/** Cable centre above top of deck slab at each hanger, ft (S4.03 longitudinal section). */
export const cableHeight = [13 + 4 / 12, 8 + 11 / 12, 5 + 10 / 12, 3 + 10 / 12, 2 + 8 / 12, 2 + 8 / 12, 3 + 10 / 12, 5 + 10 / 12, 8 + 11 / 12, 13 + 4 / 12];
/** Grid C (west buttress face) to first hanger: 4'-2" + 11'-5" (S1.04). */
export const westEndX = -36 - (4 + 2 / 12) - (11 + 5 / 12);
/** Last hanger to grid B.14 (east buttress face): 7'-8 3/4" (S1.04). */
export const eastEndX = 36 + 7 + 8.75 / 12;

export const facts = {
  cable: {
    diameterIn: 4.125, // S1.04, S4.03 section A: 4 1/8" diameter
    diameterAltIn: 4, // S4.03 section B and detail 1: "4" DIA"
    minAreaIn2: 11.8, // S1.04, S4.03: min. area of cable = 11.80 sq in
    Eksi: 18800, // S1.01 bridge cable note 4
    FyKsi: 170,
  },
  hanger: { diameterIn: 1.5, Eksi: 18800 }, // S1.04; S1.01 note 5
  girder: { section: "W24x76", Ain2: 22.4, IxIn4: 2100, Eksi: 29000 }, // S2.07 floor plan edge members
  floorBeam: { section: "W18x35", spacingFt: 8 }, // S2.07
  roofBeam: { section: "W12x26" }, // S2.07 roof plan
  column: { section: "HSS8x6x3/8" }, // S2.07, S4.03
  deck: { widthFt: 20, slabLwPsf: 42, slabNwPsf: 53, deckIn: 2, toppingIn: 3.25 }, // S2.07 legend, S1.03/S1.04 area 1
  elevations: { deckFt: 132 + 9.5 / 12, roofFt: 145 + 3.5 / 12, penthouseFt: 159 + 9.5 / 12 }, // S4.03
  hangerLoads: { dlK: 3.5, sidlLlK: 13.5 }, // S1.04 typical hanger loads
  liveLoadPsf: 125, // S1.04 area 1 (general)
  buttressWidthFt: 4, // S2.07, S4.03
} as const;

/** Design-office results printed on S1.04, used only as a reference to compare against. */
export const reference = {
  tensionSegments: ["A", "B", "C", "D", "E", "F", "G", "H", "J", "K", "L"],
  tensionK: {
    DL: [53, 47, 44, 42, 41, 41, 41, 42, 44, 47, 52],
    "SIDL+LL": [122, 108, 101, 98, 95, 94, 95, 98, 101, 108, 121],
    TL: [175, 155, 145, 140, 136, 135, 136, 140, 145, 155, 173],
  },
  displacementPoints: ["a", "b", "c", "d", "e", "f", "g", "h", "j", "k"],
  displacementIn: {
    DL: [0.07, 0.16, 0.26, 0.33, 0.38, 0.38, 0.33, 0.26, 0.16, 0.07],
    "SIDL+LL": [0.14, 0.35, 0.56, 0.75, 0.86, 0.86, 0.75, 0.56, 0.35, 0.14],
    TL: [0.21, 0.51, 0.82, 1.08, 1.24, 1.24, 1.08, 0.82, 0.51, 0.21],
  },
} as const;

/** Conflicts and gaps actually present in the drawing set. The agent must ask, not guess. */
export const ambiguities = {
  anchorage: {
    en: "The cable anchorage inside each buttress is shown (detail 2/S4.03) but not dimensioned.",
    zh: "S4.03 详图 2 画出了锚固墩内的主缆锚固，但没有标注尺寸。",
  },
  cableArea: {
    en: "Cable diameter is 4 1/8\" on S1.04 and section A/S4.03 but 4\" on section B and detail 1/S4.03; a minimum metallic area of 11.80 sq in is also given.",
    zh: "主缆直径在 S1.04 和 S4.03 剖面 A 为 4 1/8\"，在 S4.03 剖面 B 和详图 1 为 4\"；另给出最小金属面积 11.80 in²。",
  },
  slab: {
    en: "The composite deck legend (S2.07) and the 42 psf slab load (S1.04) imply lightweight concrete, but detail 11/S3.07 labels the slab NWT (normal weight).",
    zh: "S2.07 组合楼板图例和 S1.04 的 42 psf 楼板荷载对应轻质混凝土，但 S3.07 详图 11 标注为 NWT（普通混凝土）。",
  },
  supports: {
    en: "A 3\" expansion joint is shown at the Newmark end (S2.07); the support condition of the deck girders at each end is not stated.",
    zh: "S2.07 在 Newmark 端画有 3\" 伸缩缝，但没有写明两端边梁的支座条件。",
  },
} as const;
