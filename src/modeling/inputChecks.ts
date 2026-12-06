import { fields, parameterSchema, type ModelSession, type Parameters } from "./engine";

export type InputIssue = {
  id: string;
  code: "material_unconfirmed" | "missing_parameter" | "invalid_parameter";
  componentId: string;
  componentName: string;
  field: keyof Parameters;
  title: string;
  message: string;
  actionLabel: string;
};

/** Input follow-up requests only; these checks do not establish engineering safety. */
export function getInputIssues(session: ModelSession): InputIssue[] {
  const components = [...session.components].sort((a, b) =>
    a.id === session.selected ? -1 : b.id === session.selected ? 1 : 0,
  );
  return components.flatMap((component) => {
    const issues: InputIssue[] = [];
    const parsed = parameterSchema.safeParse(component.parameters);
    const invalidFields = new Set<keyof Parameters>();
    if (!parsed.success) {
      for (const problem of parsed.error.issues) {
        const field = problem.path[0] as keyof Parameters;
        if (invalidFields.has(field)) continue;
        invalidFields.add(field);
        const definition = fields.find((item) => item.key === field);
        const label = definition?.label ?? "材料";
        const value: unknown = component.parameters[field];
        const missing = value === undefined || value === null || value === "";
        issues.push({
          id: component.id + ":" + field,
          code: missing ? "missing_parameter" : "invalid_parameter",
          componentId: component.id,
          componentName: component.name,
          field,
          title: component.name + " · " + label + (missing ? "尚未填写" : "需要修正"),
          message: field === "material"
            ? "请选择当前构件的材料，并依据可靠资料核对材料参数。"
            : "请填写" + label + "，允许范围 " + definition?.min + "–" + definition?.max + " " + definition?.unit + "；范围检查不代表工程校核。",
          actionLabel: missing ? "填写" + label : "修正" + label,
        });
      }
    }
    const invalidMaterial = ["material", "elasticModulus", "density", "poisson"].some((field) => invalidFields.has(field as keyof Parameters));
    if (!component.materialConfirmed && !invalidMaterial) {
      issues.push({
        id: component.id + ":material_confirmation",
        code: "material_unconfirmed",
        componentId: component.id,
        componentName: component.name,
        field: "material",
        title: component.name + " · 材料信息待核对",
        message: "当前已填写材料（" + component.parameters.material + "），但材料、弹性模量、密度和泊松比尚未由你核对。初始值来自示例，请依据实际资料确认或修正。",
        actionLabel: "核对材料信息",
      });
    }
    return issues;
  });
}
