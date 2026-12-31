// Match complete drawing IDs (G1 must never consume G10). Unadorned numbers
// and plain words also occur in prose, so require an explicit marker for those.
// Uppercase codes joined by hyphens (C-N, S-W-N, BT-W) are clearly IDs and need
// no marker; a full stop that ends the sentence after one does not join it.
const codeId = /^[A-Z]+(?:-[A-Z]+)+$/;
function targetPattern(id: string) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (codeId.test(id)) return new RegExp("(?<![A-Za-z0-9_.-])(?:#|@)?" + escaped + "(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_])", "u");
  const marker = /\d/.test(id) && /\D/.test(id) ? "(?:#|@)?" : "(?:#|@|构件\\s*|component\\s+)";
  return new RegExp("(?<![A-Za-z0-9_.-])" + marker + escaped + "(?![A-Za-z0-9_.-])", "u");
}

export function mentionsTarget(text: string, id: string) {
  return targetPattern(id).test(text);
}

export function stripTarget(text: string, id: string) {
  return text.replace(targetPattern(id), "").trim();
}

// Components an open review question points at. IDs must match whole (G1 ≠ G10,
// Chinese IDs included). A question naming any existing ID ignores names; otherwise
// a name counts only when no other component shares it.
export function pendingTargets(components: { id: string; name: string }[], questions: string[]) {
  const names = new Map<string, number>();
  for (const c of components) names.set(c.name, (names.get(c.name) ?? 0) + 1);
  const ids = new Set<string>();
  for (const q of questions) {
    const lead = q.split(" · ")[0].trim();
    const byId = components.filter(c => lead === c.id || mentionsTarget(q, c.id));
    const named = components.filter(c => c.name.trim() && names.get(c.name) === 1 && q.includes(c.name));
    // Prefer the longest name: 主梁10 must not also mark 主梁1.
    const hits = byId.length ? byId : named.filter(c => !named.some(o => o !== c && o.name.includes(c.name)));
    for (const c of hits) ids.add(c.id);
  }
  return ids;
}
