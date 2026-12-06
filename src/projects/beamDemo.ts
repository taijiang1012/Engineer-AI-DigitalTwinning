export const beamFields = {
  span: ["跨度（m）", 12],
  width: ["截面宽度（m）", 0.4],
  depth: ["截面高度（m）", 0.8],
  elasticModulus: ["弹性模量（Pa）", 30e9],
  density: ["密度（kg/m³）", 2500],
  poisson: ["泊松比", 0.2],
} as const;

export type BeamField = keyof typeof beamFields;
export type BeamDraft = Partial<Record<BeamField, number>>;
