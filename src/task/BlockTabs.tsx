import { useLanguage } from "../design/Language";

export type Pair = [string, string];

export function usePick() {
  const { locale } = useLanguage();
  return (pair: Pair) => locale === "en" ? pair[1] : pair[0];
}

/** One block per page at a time: the row of buttons under the page title. */
export default function BlockTabs<K extends string>({ blocks, active, onChange, label }: {
  blocks: { key: K; title: Pair; count?: number; alert?: boolean }[];
  active: K; onChange: (key: K) => void; label: string;
}) {
  const pick = usePick();
  return <div className="tw-blocks" role="group" aria-label={label}>
    {blocks.map(block => <button key={block.key} type="button" aria-pressed={block.key === active}
      className={block.alert ? "alert" : undefined} onClick={() => onChange(block.key)}>
      {pick(block.title)}{block.count !== undefined && <span>{block.count}</span>}
    </button>)}
  </div>;
}
