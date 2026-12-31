import { parameterSchema, type Parameters } from "../modeling/engine";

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

/** Convert only the explicitly reviewed draft. The browser uses MPa, the connector uses Pa. */
export function staticBeamInput(draft: BeamDraft, material: Parameters["material"] | "") {
  const parameters = parameterSchema.safeParse({
    length: draft.span, width: draft.width, height: draft.depth, material,
    elasticModulus: draft.elasticModulus === undefined ? undefined : draft.elasticModulus / 1e6,
    density: draft.density, poisson: draft.poisson, offsetX: 0, offsetZ: 0,
  });
  if (!parameters.success) return null;
  return {
    structure: "girder", length: parameters.data.length,
    components: [{
      id: "G1", name: "主梁 G1", group: "主承重结构", kind: "girder",
      stage: 4, x: 0, z: 0, parameters: parameters.data, materialConfirmed: false,
    }],
  };
}
