export const workflows = [
  {
    id: "WF-001",
    bridgeId: "SB-0002",
    title: "Possible bearing displacement",
    component: "Pier bearings",
    confidence: 78,
    state: "pending",
    waiting: "5 days",
    finding: "Relative bearing position exceeds the sample baseline by 4.2 mm.",
    basis:
      "Comparison with the previous inspection geometry; the east edge is partially occluded.",
    evidence: {
      kind: "Geometry comparison",
      name: "EMC_sample_scan_02.ply",
      detail: "Pier P2 · east bearing · scan region 12–18 m",
      values: [0, 1.1, 1.4, 2.2, 2.9, 4.2],
      unit: "mm",
    },
    created: "Nov 8, 2026",
    history: [
      {
        action: "Finding created by demo workflow",
        by: "Geometry comparison",
        date: "Nov 8, 2026",
      },
    ],
  },
  {
    id: "WF-002",
    bridgeId: "SB-0006",
    title: "Surface defect needs classification",
    component: "Deck slab",
    confidence: 64,
    state: "pending",
    waiting: "2 days",
    finding:
      "A sample surface patch could indicate spalling; visual confirmation is required.",
    basis:
      "The sample surface pattern has low image quality. No automatic defect classification was accepted.",
    evidence: {
      kind: "Photo region",
      name: "HUR_sample_inspection_07.jpg",
      detail: "Deck D1 · north edge · region 03",
      values: [0.18, 0.32, 0.45, 0.52, 0.63, 0.64],
      unit: "score",
    },
    created: "Nov 11, 2026",
    history: [
      {
        action: "Finding flagged for human judgment",
        by: "Surface analysis",
        date: "Nov 11, 2026",
      },
    ],
  },
  {
    id: "WF-003",
    bridgeId: "SB-0001",
    title: "Point-cloud alignment",
    component: "Deck slab",
    confidence: 96,
    state: "completed",
    waiting: "",
    finding: "Sample point cloud aligned with a 6.2 mm registration residual.",
    basis:
      "Iterative closest-point registration against the sample model. This is an illustrative result, not analysis of an uploaded scan.",
    evidence: {
      kind: "Registration residual",
      name: "BROADWAY_sample_alignment.csv",
      detail: "Cloud A → Model v2.4 · sample residual history",
      values: [34, 21, 15, 11, 8, 6.2],
      unit: "mm",
    },
    created: "Nov 13, 2026",
    history: [
      {
        action: "Registration completed; no approval required",
        by: "Alignment workflow",
        date: "Nov 13, 2026",
      },
    ],
  },
];
