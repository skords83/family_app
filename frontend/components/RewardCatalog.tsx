import { RewardIcon } from './RewardIcon';

export type Offer = { id: string; title: string; price: number; group: string };
const groups = [
  ['persoenlich', 'Für mich', 'Persönliche Wünsche'],
  ['gemeinsam', 'Für alle', 'Gemeinsam könnt ihr Punkte beitragen.'],
  ['kino', 'Familienkino', 'Wenn ein Kinoabend geöffnet ist.'],
  ['sparziel', 'Gemeinsame Sparziele', 'Die Eltern geben diese Ziele frei.'],
] as const;

export function RewardCatalog({ offers, legacy = false }: { offers: Offer[]; legacy?: boolean }) {
  const sections = legacy ? [['persoenlich', 'Belohnungen', 'Grundpreise · dein eigener Preis steht im Profil.']] : groups;
  return <div className="space-y-5">
    {sections.map(([key, title, note]) => {
      const items = offers.filter(o => o.group === key);
      if (!items.length) return null;
      return <section key={key} aria-label={title}>
        <h2 className="text-xl font-semibold text-family-text">{title}</h2>
        <p className="mb-2 text-sm text-family-text2">{note}</p>
        <div className="grid gap-2 sm:grid-cols-2 min-[1100px]:grid-cols-3">
          {items.map(o => <article key={o.id} className="min-w-0 flex items-center gap-3 p-3 rounded-xl bg-family-surface border border-family-border">
            <span className="p-2 rounded-xl bg-family-warm shrink-0"><RewardIcon id={o.id} size={40}/></span>
            <span className="min-w-0 flex-1 font-semibold text-family-text [overflow-wrap:anywhere]">{o.title}</span>
            <span className="shrink-0 text-family-text font-semibold tabular-nums">{o.price} <span className="text-xs text-family-text2">Pkt.</span></span>
          </article>)}
        </div>
      </section>;
    })}
    {!offers.length && <p>Noch keine Belohnungen verfügbar.</p>}
    {!legacy && <p className="rounded-xl bg-family-surface2 p-3 text-family-text2">Du hast einen anderen Wunsch? In deinem Profil kannst du ein persönliches Sparziel vorschlagen.</p>}
  </div>;
}
