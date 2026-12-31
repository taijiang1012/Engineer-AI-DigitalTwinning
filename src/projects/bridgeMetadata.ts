import { mapKind } from "../modeling/femSheet";
import type { FemSheetData } from "../setup/connector";
import type { Project } from "./store";

export type BridgeType = "girder" | "truss" | "arch" | "suspension" | "cable_stayed";

type Member = { kind?: unknown; category?: unknown; name?: unknown; count?: unknown };

function members(value: unknown): Member[] {
  return Array.isArray(value) ? value.filter(row => row && typeof row === "object" && !Array.isArray(row)) : [];
}

function inferType(title: string, rows: Member[]): BridgeType | undefined {
  const kinds = new Set<string>();
  const stays = /斜拉|\bcable[ _-]?stayed\b|\bstay(?:[ _-]?cables?)?\b/i;
  if (stays.test(title)) return "cable_stayed";
  for (const row of rows) {
    const category = row.kind ?? row.category;
    const kind = typeof category === "string" ? category : "";
    const name = typeof row.name === "string" ? row.name : "";
    if (stays.test(kind) || stays.test(name)) return "cable_stayed";
    // Bracing is common on girder and suspension bridges too.
    const mapped = mapKind(kind, name);
    if (mapped && kind.toLowerCase() !== "brace") kinds.add(mapped);
  }
  if (/悬索|吊桥|\bsuspension\b|\bsuspended\b/i.test(title) || kinds.has("cable")) return "suspension";
  if (/拱桥|\barch\b/i.test(title) || kinds.has("arch")) return "arch";
  if (/桁架|桁梁|\btruss\b/i.test(title) || kinds.has("truss")) return "truss";
  if (/梁桥|简支梁|连续梁|\bgirder\b|\bbeam bridge\b/i.test(title) || kinds.has("girder")) return "girder";
}

/** Use the saved model when present. Before import, show the drawing schedule's
 * member quantities, without expanding supports or counting mesh elements. */
export function bridgeMetadata(project?: Project, data?: FemSheetData): { bridgeType?: BridgeType; componentCount?: number } {
  const sheet = data?.sheet;
  const schedule = members(sheet && typeof sheet === "object" && "components" in sheet ? sheet.components : undefined);
  const rows = schedule.length ? schedule : members(data?.components).filter(row => row.category !== "support");
  const quantity = rows.reduce((n, { count }) =>
    n + (typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 1), 0);
  let bridgeType = inferType(data?.build?.title ?? "", rows);
  if (project) {
    const model = project.bridge.model;
    // "concrete" is the default on import. Both cable systems share the model "suspension".
    if (model === "concrete") {
      bridgeType ??= inferType(project.name, project.inputs ?? []);
    } else if (model === "suspension") {
      const stayed = bridgeType === "cable_stayed" || inferType(project.name, project.inputs ?? []) === "cable_stayed";
      bridgeType = stayed ? "cable_stayed" : "suspension";
    } else {
      bridgeType = model;
    }
  }
  return {
    bridgeType,
    componentCount: project?.inputs?.length || quantity || undefined,
  };
}
