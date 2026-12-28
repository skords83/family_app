import { createHash } from 'node:crypto';
import { pool } from '../db/pool';
import { boardEnabled, regularId } from './donetickBoard';
import { type Absence, responsible, pendingDishwasher, dishwasher, paused } from './absences';
import { allBreaks, keepLunch, pauseTask, shift } from './schoolDays';
import { checkedOrigin, Child, fetchTaskData, fetchHistory, fetchHistorySnapshot, linkChildren, SyncError } from './donetick';
import { APP_TZ, formatDateInAppTz, getTodayInAppTz } from '../utils/date';

type Status = 'open' | 'pending' | 'done' | 'excused' | 'unknown';
export type Duty = { chore: number; child: string; title: string; status: Status; seen: string };
export type Completion = { id: number; chore: number; child: string; at: string; title: string };
export type Day = { day: string; first: string; last: string; gap: boolean; children: string[]; duties: Duty[]; extra: Completion[] };
type Current = Omit<Duty, 'seen'>;
const clock = new Intl.DateTimeFormat('de-DE',{timeZone:APP_TZ,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const localTime = (at: string) => clock.format(new Date(at));
const key = (t: {chore:number;child:string}) => t.chore+':'+t.child;

// An observed scheduled occurrence (chore, child, due day) is not inferred from
// earned points or today's recurrence settings. Unmatched history is kept apart.
export function mergeDay(day: string, at: string, children: string[], current: Current[],
  completed: Completion[], prior?: Day, isExcused: (d:Duty)=>boolean = ()=>false): Day {
  if (prior && prior.day!==day) throw Error('Wrong observation day');
  const map = new Map((prior?.duties??[]).map(d=>[key(d),{...d}]));
  for(const d of current) {
    const old=map.get(key(d));
    map.set(key(d),{...d,seen:old?.seen??at,status:old?.status==='done'?'done':d.status});
  }
  const visible=new Set(current.map(key));
  const matched=new Set<number>();
  for(const d of map.values()){
    const candidates=completed.filter(c=>key(c)===key(d)&&c.at>=d.seen);
    // Repeated same-day events must never increase the denominator or count twice.
    if(candidates.length===1 && d.status!=='excused'){
      d.status='done';matched.add(candidates[0].id);
    }else if(candidates.length>1){d.status='unknown';}
    else if(d.status!=='done' && isExcused(d))d.status='excused';
    else if(!visible.has(key(d)) && d.status!=='done' && d.status!=='excused')d.status='unknown';
  }
  // An old completed record is retained if history temporarily omits it.
  const extras=completed.filter(c=>!matched.has(c.id));
  for(const previous of prior?.extra??[])if(!completed.some(c=>c.id===previous.id))extras.push(previous);
  const gap = !!prior?.gap || (!!prior && (Date.parse(at)-Date.parse(prior.last)>35*60000 ||
    children.some(c=>!prior.children.includes(c)) || prior.children.some(c=>!children.includes(c))));
  return {day,first:prior?.first??at,last:at,gap,children,duties:[...map.values()],extra:extras};
}
export function summarize(day: Day, child: string, today: string, now=new Date()){
  if(!day.children.includes(child))return null;
  const duties=day.duties.filter(d=>d.child===child);
  const extra=day.extra.filter(c=>c.child===child);
  const total=duties.filter(d=>d.status!=='excused').length;
  const done=duties.filter(d=>d.status==='done').length;
  const pending=duties.filter(d=>d.status==='pending').length;
  const unknown=duties.some(d=>d.status==='unknown');
  const coverage=localTime(day.first)<='00:30'&&!day.gap&&
    (day.day===today?now.getTime()-Date.parse(day.last)<=35*60000:localTime(day.last)>='23:45');
  // Unmatched completions can be overdue work or tasks finished before first observation.
  const reliable=coverage&&!unknown&&!extra.length;
  return {total,done,pending,excused:duties.length-total,ratio:reliable&&total?Math.round(100*done/total):null,
    reliable,live:day.day===today,details:duties.map(({title,status})=>({title,status})),
    extra:extra.map(c=>c.title),last:day.last};
}
function historyEvents(payload:unknown, tasks: {id:number;title:string}[],
  links: ReturnType<typeof linkChildren>, now:Date): Completion[]{
  const rows=(payload as {res?:unknown})?.res;
  if(!Array.isArray(rows))throw new SyncError('Aufgabenverlauf nicht verfügbar.');
  const result=new Map<number,Completion>();
  for(const row of rows){
    if(row?.status!==1)continue;
    const task=tasks.find(t=>t.id===row.choreId);
    const child=links.find(c=>c.remote===row.completedBy && c.remote!==null);
    if(!task||!child||!regularId(task.id))continue;
    if(!Number.isSafeInteger(row.id)||typeof row.performedAt!=='string'||
      !/(Z|[+-]\d\d:\d\d)$/.test(row.performedAt)||!Number.isFinite(Date.parse(row.performedAt))||
      Date.parse(row.performedAt)>now.getTime())throw new SyncError('Aufgabenverlauf widersprüchlich.');
    const e={id:row.id,chore:task.id,child:child.id,at:new Date(row.performedAt).toISOString(),title:task.title};
    const old=result.get(e.id);
    if(old&&JSON.stringify(old)!==JSON.stringify(e))throw new SyncError('Aufgabenverlauf widersprüchlich.');
    result.set(e.id,e);
  }
  return [...result.values()];
}
const source=()=>checkedOrigin(process.env.DONETICK_URL??'',process.env.DONETICK_API_TOKEN??'');
const prefix=(origin:string)=>'task-statistics:v1:'+createHash('sha256').update(origin).digest('hex')+':';
async function children(){
  return (await pool.query<Child>("SELECT id,name FROM users WHERE role='child' ORDER BY name")).rows;
}
// Dedicated, namespaced durable records in the existing JSON store. No schema or
// deployment-label change. No cache invalidation outside this namespace.
let running:Promise<void>|undefined;
export function collectStatistics(){
  if(!running)running=collect().finally(()=>{running=undefined;});
  return running;
}
async function collect(){
  if(!await boardEnabled())return;
  const origin=source(),token=process.env.DONETICK_API_TOKEN!;
  const [{snapshot}, people, history, days]=await Promise.all([
    fetchTaskData(origin,token),children(),fetchHistory(origin,token,fetch,2),
    pool.query<Absence>("SELECT child,mode,to_char(day,'YYYY-MM-DD') AS day FROM family_absences").then(r=>r.rows),
  ]);
  const now=new Date(),at=now.toISOString(),today=formatDateInAppTz(now);
  if(formatDateInAppTz(new Date(snapshot.at))!==today)return;
  const links=linkChildren(people,snapshot.members,process.env.DONETICK_USER_MAP??'');
  if(!links.length||links.some(c=>c.remote===null))throw new SyncError('Kinderzuordnung unvollständig.');
  const all=allBreaks(),current:Current[]=[];
  for(const t of snapshot.tasks){
    if(t.date!==today||!regularId(t.id))continue;
    const linked=links.find(c=>c.remote===t.owner);
    if(!linked)continue; // parent-owned duties are not children's duties
    const owner=t.pending&&t.title===dishwasher?await pendingDishwasher(origin,t,links):responsible(t,links,days,today);
    if(!owner||paused(days,owner.id,t.title,today)||pauseTask(t,all,keepLunch(owner.id))){
      current.push({chore:t.id,child:(owner??linked).id,title:t.title,status:'excused'});continue;
    }
    current.push({chore:t.id,child:owner.id,title:t.title,status:t.pending?'pending':'open'});
  }
  const cacheKey=prefix(origin)+today;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    // Serialize across container overlap during a restart.
    await client.query('SELECT pg_advisory_xact_lock(726094)');
    const {rows}=await client.query<{data:Day}>('SELECT data FROM widget_cache WHERE widget_type=$1',[cacheKey]);
    const prior=rows[0]?.data;
    if(prior&&prior.last>=at){await client.query('ROLLBACK');return;}
    const knownTasks=[...snapshot.tasks, ...(prior?.duties??[]).map(d=>({id:d.chore,title:d.title}))];
    const completed=historyEvents(history,knownTasks,links,now).filter(c=>formatDateInAppTz(new Date(c.at))===today);
    const merged=mergeDay(today,at,people.map(p=>p.id),current,completed,prior,d=>
      paused(days,d.child,d.title,today)||pauseTask({title:d.title,date:today,pending:false},all,keepLunch(d.child)));
    await client.query(`INSERT INTO widget_cache(widget_type,data,fetched_at) VALUES($1,$2,now())
      ON CONFLICT(widget_type) DO UPDATE SET data=excluded.data,fetched_at=excluded.fetched_at`,
      [cacheKey,JSON.stringify(merged)]);
    await client.query('DELETE FROM widget_cache WHERE widget_type LIKE $1 AND widget_type < $2',[prefix(origin)+'%',prefix(origin)+shift(today,-90)]);
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
export function startTaskStatistics(){
  const run=()=>void collectStatistics().catch(()=>console.warn('Task statistics observation unavailable'));
  run();
  setInterval(run,10*60000).unref();
}

export async function statisticsReport(){
  const today=getTodayInAppTz(),days=Array.from({length:28},(_,i)=>shift(today,i-27));
  const origin=source(),p=prefix(origin);
  const [people,records,bonus]=await Promise.all([
    children(),
    pool.query<{data:Day}>('SELECT data FROM widget_cache WHERE widget_type BETWEEN $1 AND $2',[p+days[0],p+today]),
    pool.query<{user_id:string;day:string;count:number}>(`SELECT user_id,to_char(created_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD') AS day,
      count(*)::int AS count FROM point_events WHERE external_ref LIKE 'bonus:%' AND points>0
      AND created_at >= ($1::date::timestamp AT TIME ZONE 'Europe/Berlin') GROUP BY 1,2`,[days[0]]),
  ]);
  const stored=new Map(records.rows.map(r=>[r.data.day,r.data]));
  let historical:Completion[]|undefined;
  if(days.some(d=>!stored.has(d))){
    try{
      const token=process.env.DONETICK_API_TOKEN!;
      const [snapshot,history]=await Promise.all([fetchHistorySnapshot(origin,token),fetchHistory(origin,token,fetch,28)]);
      const links=linkChildren(people,snapshot.members,process.env.DONETICK_USER_MAP??'');
      if(links.every(c=>c.remote!==null))historical=historyEvents(history,snapshot.tasks,links,new Date());
    }catch{/* no invented history */}
  }
  return {today,days,historyAvailable:historical!==undefined,children:people.map(c=>({...c,days:days.map(day=>{
    const row=stored.get(day);
    const observed=row?summarize(row,c.id,today):null;
    const proven=historical?.filter(e=>e.child===c.id&&formatDateInAppTz(new Date(e.at))===day)??[];
    return {day,observed,history:observed?[]:proven.map(e=>e.title),
      bonus:bonus.rows.find(b=>b.user_id===c.id&&b.day===day)?.count??0};
  })}))};
}
