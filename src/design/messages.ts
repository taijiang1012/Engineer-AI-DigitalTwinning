import english from "./en.json";

const entries: Readonly<Record<string, string>> = english;
const dynamicEntries = Object.entries(entries)
  .filter(([key, translation]) => key !== translation && /\{\d+\}/.test(key))
  .map(([key, translation]) => {
    const parts = key.split(/(\{\d+\})/);
    const indices: number[] = [];
    const pattern = parts.map((part, index) => {
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      indices.push(Number(part.slice(1, -1)));
      return "(.+?)";
    }).join("");
    return { pattern: new RegExp("^" + pattern + "$"), indices, translation, length: key.length };
  })
  // Try the most specific template first. Otherwise a short template such as
  // "请填写{0}" would swallow a longer sentence like "请填写{0}，允许范围 {1}–{2} {3}…"
  // and leave the rest of it untranslated.
  .sort((a, b) => b.length - a.length);

export function translateEnglish(value: string): string {
  const key = value.trim().replace(/\s+/g, " ");
  if (!/[\p{Script=Han}]/u.test(key)) return value;
  let translation = Object.hasOwn(entries, key) ? entries[key] : undefined;
  if (translation === undefined) {
    for (const entry of dynamicEntries) {
      const match = entry.pattern.exec(key);
      if (match) {
        translation = entry.translation.replace(/\{(\d+)\}/g, (_placeholder, index) => {
          const captured = match[entry.indices.indexOf(Number(index)) + 1];
          return captured && captured !== key ? translateEnglish(captured) : captured ?? "";
        });
        break;
      }
    }
  }
  return translation === undefined ? value : value.replace(/\S[\s\S]*\S|\S/, () => translation);
}
