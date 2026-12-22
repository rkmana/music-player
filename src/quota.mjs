const SECOND=1000;
export const DAY=86400000;
export const MONTH_WINDOW=31*DAY;
export const SECOND_LIMIT=10;
export const MONTH_LIMIT=500000;
export const CATALOG_SECOND_LIMIT=5;
export const CATALOG_MONTH_LIMIT=100000;

export function reserveQuota(previous, incomingTime, {second=SECOND_LIMIT,month=MONTH_LIMIT}={}){
  const state=previous||{clock:0,stamps:[],days:[]};
  const now=Math.max(state.clock,incomingTime);
  const windowStart=now-MONTH_WINDOW;
  const stamps=state.stamps.filter(t=>t>now-SECOND);
  // Retain whole UTC days if any part intersects the window. This may count
  // slightly more history, never less. No UTC-month rollover burst.
  const days=state.days.filter(([date])=>date+DAY>windowStart).map(e=>e.slice());
  const used=days.reduce((a,[,count])=>a+count,0);
  if(used>=month)return {allowed:false,reason:'month',retryAfter:Math.max(1,Math.ceil((days[0][0]+DAY+MONTH_WINDOW-now)/1000))};
  if(stamps.length>=second)return {allowed:false,reason:'second',retryAfter:Math.max(1,Math.ceil((stamps[0]+SECOND-now)/1000))};
  stamps.push(now);
  const today=Math.floor(now/DAY)*DAY;
  if(days.at(-1)?.[0]===today)days.at(-1)[1]++;
  else days.push([today,1]);
  return {allowed:true,state:{clock:now,stamps,days}};
}

// One ID for the deployment/key, not one per visitor, URL, or Worker instance.
export class AudiusQuota {
  constructor(ctx){
    this.storage=ctx.storage;
    this.storage.sql.exec('CREATE TABLE IF NOT EXISTS quota (id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL)');
  }
  fetch(request){
    const path=new URL(request.url).pathname;
    if(request.method!=='POST'||!['/reserve','/reserve/catalog'].includes(path))return new Response(null,{status:404});
    try {
      const decision=this.storage.transactionSync(()=>{
        const row=this.storage.sql.exec('SELECT state FROM quota WHERE id = 1').toArray()[0];
        const previous=row?JSON.parse(row.state):null;
        const now=Date.now();
        const result=reserveQuota(previous,now);
        if(!result.allowed)return result;
        if(path==='/reserve/catalog'){
          const catalog=reserveQuota(previous?.catalog,Math.max(now,result.state.clock),{
            second:CATALOG_SECOND_LIMIT,month:CATALOG_MONTH_LIMIT
          });
          if(!catalog.allowed)return {...catalog,reason:'catalog-'+catalog.reason};
          result.state.catalog=catalog.state;
        }else if(previous?.catalog){
          result.state.catalog=previous.catalog;
        }
        this.storage.sql.exec('INSERT INTO quota (id, state) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state',JSON.stringify(result.state));
        return result;
      });
      if(decision.allowed)return new Response(null,{status:204});
      return Response.json({reason:decision.reason},{status:429,headers:{'Retry-After':String(decision.retryAfter)}});
    }catch{
      return new Response(null,{status:503});
    }
  }
}
