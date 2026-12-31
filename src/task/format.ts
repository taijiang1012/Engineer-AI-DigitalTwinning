// Display-only formatting and source deduplication helpers.
// Stored model data and editable input drafts always keep full precision.

const SOURCE_SPLIT_RE = /[;；\n]+/;
const TRAILING_PUNCT_RE = /[;；,，。.、:：\s]+$/;
const LEADING_PUNCT_RE = /^[;；,，。.、:：\s]+/;

function normalizeSourceKey(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[，、]/g, ",")
    .replace(/[：]/g, ":")
    .replace(/[；]/g, ";")
    .replace(/[–—−]/g, "-")
    .replace(LEADING_PUNCT_RE, "")
    .replace(TRAILING_PUNCT_RE, "")
    .replace(/\s*([,():;-])\s*/g, "$1")
    .trim();
}

function cleanSourceEntry(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(LEADING_PUNCT_RE, "")
    .replace(TRAILING_PUNCT_RE, "")
    .trim();
}

/**
 * Split a source string on semicolons/newlines and deduplicate entries after
 * normalizing whitespace and punctuation, preserving first-seen order.
 */
export function dedupeSources(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(SOURCE_SPLIT_RE)) {
    const display = cleanSourceEntry(part);
    if (!display) continue;
    const key = normalizeSourceKey(display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(display);
  }
  return out;
}

export function formatSourceList(raw?: string | null, separator = "; "): string {
  return dedupeSources(raw).join(separator);
}

/**
 * Remove a redundant trailing component ID from a display name when the ID is
 * already rendered in its own badge/tag.
 */
export function stripTrailingId(name: string, id: string): string {
  const trimmed = name.trim();
  const suffix = id.trim();
  if (!suffix || trimmed === suffix) return trimmed;
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = trimmed.replace(new RegExp(`\\s+${escaped}$`), "").trim();
  return stripped || trimmed;
}

/**
 * Trim trailing decimal zeros and avoid "-0".
 */
function stripTrailingZeros(text: string): string {
  if (!text.includes(".")) return text === "-0" ? "0" : text;
  const cleaned = text.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
  return cleaned === "-0" ? "0" : cleaned;
}

/**
 * Format a numeric value for display with a maximum number of decimals while
 * avoiding rounding tiny nonzero values down to "0".
 */
export function formatDecimal(value: number, maxDecimals = 3): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  const rounded = Number(value.toFixed(maxDecimals));
  if (rounded === 0 && abs > 0) {
    // Keep up to 3 significant digits for very small nonzero numbers.
    return stripTrailingZeros(value.toPrecision(3));
  }
  return stripTrailingZeros(value.toFixed(maxDecimals));
}

export type LengthUnit = "m" | "mm" | "ft" | "in";

/**
 * Format a length for display:
 * - m: up to 3 decimals (e.g. 15.445217 -> "15.445", 2.600 -> "2.6")
 * - mm: up to 1 decimal
 * - ft / in: up to 2 decimals
 */
export function formatLength(value: number, unit: LengthUnit = "m"): string {
  const decimals = unit === "mm" ? 1 : unit === "ft" || unit === "in" ? 2 : 3;
  return formatDecimal(value, decimals);
}

const PARAM_DECIMALS: Record<string, number> = {
  length: 3,
  width: 3,
  height: 3,
  offsetX: 1,
  offsetZ: 1,
  elasticModulus: 2,
  density: 2,
  poisson: 4,
};

/**
 * Format a numeric model parameter for display without altering its stored value.
 */
export function formatParamValue(key: string, value: string | number): string {
  const num = typeof value === "number" ? value : value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(num)) return String(value);
  const decimals = PARAM_DECIMALS[key] ?? 3;
  return formatDecimal(num, decimals);
}
