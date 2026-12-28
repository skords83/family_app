'use client';
import { useEffect, useRef, useState } from 'react';
import { RewardIcon } from './RewardIcon';

const choices = [
  ['persoenlich-08', '3D-Druck'], ['gemeinsam-04', 'Spielen'],
  ['persoenlich-05', 'Lieblingsessen'], ['persoenlich-04', 'Backen & Basteln'],
  ['persoenlich-07', 'Überraschung'], ['personal-goal', 'Etwas anderes'],
] as const;

export function GoalProposal({ submit, busy }: {
  submit: (data: {detail: string; icon: string}) => Promise<boolean>; busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [choice, choose] = useState('');
  const [description, describe] = useState('');
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  function close() { dialog.current?.close(); setOpen(false); }
  return <section className="min-w-0 rounded-2xl bg-family-surface border border-family-border p-4">
    <button className="w-full min-h-12 rounded-xl bg-emerald-800 text-white px-3 py-3 font-semibold" onClick={() => {choose('');describe('');fail(false);setOpen(true);}}>
      Eigenen Wunsch vorschlagen
    </button>
    {open && <dialog ref={dialog} onCancel={e=>{e.preventDefault();if(!busy)close();}} aria-labelledby="wish-title"
      className="m-auto w-[calc(100%-24px)] max-w-xl max-h-[85dvh] overflow-y-auto overflow-x-hidden rounded-2xl border border-family-border bg-family-surface text-family-text p-4 sm:p-5 backdrop:bg-black/50">
      <form className="min-w-0 space-y-3" onSubmit={async e=>{
        e.preventDefault();
        const label=choices.find(c=>c[0]===choice)?.[1];
        if(!label||busy)return;
        fail(false);
        if(await submit({ detail:description.trim()||label, icon:choice }))close();else fail(true);
      }}>
        <div className="flex items-center justify-between gap-2">
          <h2 id="wish-title" className="text-xl font-semibold">Was wünschst du dir?</h2>
          <button type="button" className="min-h-11 px-3 rounded-xl bg-family-surface2" onClick={close} disabled={busy}>Schließen</button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" aria-label="Wunsch auswählen">
          {choices.map(([id,label])=><button type="button" key={id} aria-pressed={choice===id} disabled={busy}
            onClick={()=>choose(id)} className={'min-w-0 min-h-20 p-2 rounded-xl border flex flex-col items-center justify-center gap-1 text-center break-words '+(choice===id?'bg-family-warm ring-2 ring-emerald-700 border-emerald-700':'bg-family-surface2 border-family-border')}>
            <RewardIcon id={id} size={40}/><span className="text-sm font-semibold">{label}</span>
          </button>)}
        </div>
        <label className="block min-w-0 text-sm">Meinen Wunsch beschreiben (optional)
          <textarea value={description} onChange={e=>describe(e.target.value)} maxLength={90} rows={2} disabled={busy}
            className="block w-full min-w-0 max-w-full resize-none rounded-xl border border-family-border-ui bg-family-surface2 p-2 text-base" />
        </label>
        <p className="text-sm text-family-text2">Du musst nichts schreiben. Deine Eltern besprechen den Wunsch mit dir.</p>
        {failed && <p role="alert">Wunsch nicht gespeichert. Bitte erneut versuchen oder deine Figur auflegen.</p>}
        <button type="submit" disabled={!choice||busy} className="w-full min-h-12 rounded-xl bg-emerald-800 text-white p-3 font-semibold disabled:opacity-40">{busy?'Speichere …':'Wunsch vorschlagen'}</button>
      </form>
    </dialog>}
  </section>;
}
