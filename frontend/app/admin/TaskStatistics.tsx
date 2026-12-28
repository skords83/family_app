'use client';
import { useEffect, useState } from 'react';

type Observation = {total:number;done:number;pending:number;excused:number;ratio:number|null;reliable:boolean;live:boolean;
  details:{title:string;status:string}[];extra:string[];last:string};
type Entry = {day:string;observed:Observation|null;history:string[];bonus:number};
type Report = {today:string;days:string[];children:{id:string;name:string;days:Entry[]}[]};
const label=(day:string)=>new Date(day+'T12:00:00Z').toLocaleDateString('de-DE',{day:'2-digit',month:'2-digit',timeZone:'Europe/Berlin'});
const status:Record<string,string>={done:'Erledigt',pending:'Zur Bestätigung',open:'Offen',excused:'Entschuldigt',unknown:'Unklar'};
const panel='rounded-2xl bg-family-surface border border-family-border p-3 sm:p-4 min-w-0';
export function StatisticsView({report}:{report:Report}){
  const [range,setRange]=useState(7);
  const [offset,setOffset]=useState(0);
  const [selected,select]=useState<{child:string;day:string}>();
  const all=report.days.slice(-(range+offset),offset?-offset:undefined);
  const detail=report.children.find(c=>c.id===selected?.child);
  const entry=detail?.days.find(d=>d.day===selected?.day);
  return <section className={panel+' space-y-4'} aria-label="Aufgabenstatistik">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-bold">Aufgabenverlauf</h2>
      <div className="flex gap-2">
        {[7,28].map(n=><button key={n} aria-pressed={range===n} onClick={()=>{setRange(n);setOffset(0);select(undefined);}}
          className={'rounded-xl px-3 min-h-11 border '+(range===n?'bg-family-warm font-semibold':'bg-family-surface2')}>{n} Tage</button>)}
      </div>
    </div>
    <div className="flex items-center justify-between gap-2">
      <button aria-label="Frühere Woche" disabled={offset+range>=report.days.length} onClick={()=>setOffset(o=>o+7)} className="min-h-11 px-3 rounded-xl bg-family-surface2 disabled:opacity-40">‹</button>
      <p className="text-sm">{label(all[0])} – {label(all[all.length-1])}</p>
      <button aria-label="Neuere Woche" disabled={!offset} onClick={()=>setOffset(o=>Math.max(0,o-7))} className="min-h-11 px-3 rounded-xl bg-family-surface2 disabled:opacity-40">›</button>
    </div>
    {/* 28-day view uses four compact seven-day grids, never a horizontal scroller. */}
    {Array.from({length:Math.ceil(all.length/7)},(_,i)=>all.slice(i*7,i*7+7)).reverse().map(week=>
      <div key={week[0]} className="space-y-2">
        <p className="text-sm font-semibold text-family-text2">{label(week[0])} – {label(week[week.length-1])}</p>
        {report.children.map(c=><div key={c.id} className="min-w-0 rounded-xl bg-family-surface2 p-2">
          <div className="flex justify-between gap-2 mb-1"><strong>{c.name}</strong>
            <span className="text-xs text-family-text2">{(()=>{
              const valid=c.days.filter(d=>week.includes(d.day)&&d.observed?.reliable&&!d.observed.live&&d.observed.total>0);
              const total=valid.reduce((n,d)=>n+d.observed!.total,0);
              return total?'Ø '+Math.round(valid.reduce((n,d)=>n+d.observed!.done,0)*100/total)+'% · '+valid.length+' Tage':'Noch kein verlässlicher Ø';
            })()}</span></div>
          <div className="grid grid-cols-7 gap-1">
            {week.map(day=>{
              const d=c.days.find(d=>d.day===day),o=d?.observed;
              const pct=o?.ratio;
              const value=pct!=null?pct+'%':o?.reliable&&o.total===0?'frei':o?'~':d?.history.length?d.history.length+'✓':'–';
              const tone=pct!=null?(pct>=90?'bg-family-good text-family-success':pct>=75?'bg-family-warm text-family-text':'bg-family-surface3 text-family-text'):'bg-family-surface text-family-text2';
              return <button key={day} aria-label={c.name+' '+label(day)+': '+(pct!=null?pct+' Prozent':value==='frei'?'keine Aufgaben':value==='~'?'unvollständig':d?.history.length?'belegte Abschlüsse':'keine Daten')}
                aria-pressed={selected?.child===c.id&&selected.day===day} onClick={()=>select({child:c.id,day})}
                className={'rounded-lg min-w-0 min-h-12 flex flex-col items-center justify-center px-0.5 border border-family-border '+tone+(selected?.child===c.id&&selected.day===day?' ring-2 ring-family-accent':'')}>
                <span className="text-[10px]">{label(day)}</span><strong className="text-xs sm:text-sm">{value}</strong>
                {o?.pending?<span className="text-[10px]">+{o.pending}?</span>:null}
                {o?.live?<span className="text-[9px]">heute</span>:null}
              </button>;
            })}
          </div>
        </div>)}
      </div>)}
    <p className="text-xs text-family-text2">~ Teilstand · – keine Daten · ✓ belegte Abschlüsse ohne bekannte Sollzahl · ? Elternbestätigung offen. Der Durchschnitt berücksichtigt nur verlässlich erfasste, abgeschlossene Tage mit Aufgaben. Heute ist vorläufig.</p>
    {entry&&detail&&<article className="rounded-xl border border-family-border p-3 space-y-2" aria-label="Tagesdetails">
      <h3 className="font-bold">{detail.name} · {label(entry.day)}</h3>
      {entry.observed ? <>
        <p>{entry.observed.done} von {entry.observed.total} beobachteten Aufgaben erledigt · {entry.observed.pending} zur Bestätigung · {entry.observed.excused} entschuldigt</p>
        {!entry.observed.reliable&&<p className="text-sm text-family-warning">Die Erfassung ist unvollständig. Keine belastbare Quote.</p>}
        <p className="text-xs text-family-text2">Stand {new Date(entry.observed.last).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'})} Uhr</p>
        {entry.observed.details.map((d,i)=><div key={i} className="flex justify-between gap-2 border-t border-family-border pt-1"><span className="min-w-0 break-words">{d.title}</span><span className="shrink-0 text-sm text-family-text2">{status[d.status]}</span></div>)}
        {!!entry.observed.extra.length&&<p className="text-sm">Weitere bestätigte Erledigungen (Solltag nicht sicher): {entry.observed.extra.join(', ')}</p>}
      </>:entry.history.length?<><p>Belegte Erledigungen aus Donetick, Sollzahl nicht bekannt:</p><ul className="list-disc pl-5">{entry.history.map((title,i)=><li key={i}>{title}</li>)}</ul></>:<p>Für diesen Tag liegt kein verlässlicher Verlauf vor.</p>}
      <p className="text-sm text-family-text2">Bonusaufgaben bestätigt: {entry.bonus} (separat, unabhängig von der Quote)</p>
    </article>}
    <div className="space-y-3">
      <h3 className="font-semibold">Individuelle Entwicklung</h3>
      {report.children.map(c=>{
        const values=c.days.filter(d=>all.includes(d.day)&&d.observed?.ratio!=null&&!d.observed.live);
        return <div key={c.id} className="rounded-xl bg-family-surface2 p-3">
          <div className="flex flex-wrap justify-between gap-2"><strong>{c.name}</strong>{values.length>0&&<span className="text-sm text-family-text2">Ø {Math.round(100*values.reduce((n,d)=>n+d.observed!.done,0)/values.reduce((n,d)=>n+d.observed!.total,0))}% · {values.length} vollständige Tage</span>}</div>
          {values.length?<div className="mt-2 flex items-end gap-1 h-20" role="img" aria-label={values.map(d=>label(d.day)+': '+d.observed!.ratio+' %').join(', ')}>
            {all.map(day=>{const n=values.find(d=>d.day===day)?.observed?.ratio;return <div key={day} className="flex-1 h-full flex items-end min-w-0" title={label(day)+(n==null?' · keine Quote':' · '+n+' %')}><div className={'w-full rounded-t '+(n==null?'bg-family-surface3':'bg-[#829875]')} style={{height:n==null?'3px':Math.max(n,1)+'%'}}/></div>;})}
          </div>:<p className="text-sm text-family-text2">Noch keine vollständigen Tagesquoten.</p>}
        </div>;
      })}
    </div>
  </section>;
}
export default function TaskStatistics({authFetch}:{authFetch:(url:string,init?:RequestInit)=>Promise<Response>}){
  const [report,setReport]=useState<Report>();
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    authFetch((process.env.NEXT_PUBLIC_API_URL??'')+'/api/donetick/statistics',{cache:'no-store',signal:controller.signal})
      .then(async r=>{const body=await r.json();if(!r.ok)throw Error(body.error??'Statistik nicht verfügbar.');if(!controller.signal.aborted)setReport(body);})
      .catch(e=>{if(!controller.signal.aborted){setReport(undefined);setError(e instanceof Error?e.message:'Statistik nicht verfügbar.');}});
    return ()=>controller.abort();
  },[authFetch,refresh]);
  return <div className="space-y-3">
    <button className="rounded-xl bg-family-surface border border-family-border px-3 min-h-11" onClick={()=>setRefresh(n=>n+1)}>Aktualisieren</button>
    {error?<p role="alert">{error}</p>:report?<StatisticsView report={report}/>:<p role="status">Statistik wird geladen …</p>}
  </div>;
}
