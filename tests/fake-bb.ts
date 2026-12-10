import {experimental_BbHttpError as BbHttpError} from '@get-bb/plugin-sdk';

export const pluginId='downshift';
export const profile={model:'small',reasoningLevel:'low',serviceTier:'default'};
export const main={model:'main',reasoningLevel:'high',serviceTier:'priority'};
export type Exec=typeof profile;
type Row=Exec&{id:string;threadId:string;groupWithNext:boolean;updatedAt:number;senderThreadId:string|null;waitingOn:{kind:'plugin';pluginId:string}|null;heldAt:number};
export const http=(status:number,message:string,code='invalid_request')=>new BbHttpError({status,code,message:`HTTP ${status}: ${message}`,body:{code,message}});
const same=(a:Exec,b:Exec)=>a.model===b.model&&a.reasoningLevel===b.reasoningLevel&&a.serviceTier===b.serviceTier;

/** A small model of BB's queue: CAS, group rules, setGroupBoundary semantics, paced recheck. */
export function fakeBb(opts:{pace?:number;threadExec?:Exec|null;provider?:string}={}){
 let now=1_000_000,stamp=1;const rows:Row[]=[],timers:{at:number;fn:()=>void}[]=[],handlers:Record<string,((p:any)=>void)[]>={};
 const thread={id:'thr_1',providerId:opts.provider??'claude-code',model:opts.threadExec?.model??null,reasoningLevel:opts.threadExec?.reasoningLevel??null};
 let lastExec:Exec|null=opts.threadExec??null;
 const fail:Record<string,(()=>Error|null)[]>={};const failNext=(path:string,...errors:(Error|null)[])=>{(fail[path]??=[]).push(...errors.map(e=>()=>e));};
 const maybeFail=(path:string)=>{const next=fail[path]?.shift()?.();if(next)throw next;};
 const recheckTimes:number[]=[];
 const release=(r:Row)=>same(r,want())||(rewrittenIds.has(r.id)&&r.model===want().model&&r.reasoningLevel===want().reasoningLevel);
 let want=()=>profile;const rewrittenIds=new Set<string>();
 /** With a registered message.dispatch handler, the real hook decides instead of `want`. */
 let hook:((ctx:any)=>any)|null=null;const decisions:any[]=[];
 const decide=(group:Row[])=>{const h=group[0]!,d=hook!({thread:{id:h.threadId,providerId:thread.providerId},attempt:'start-turn',initiator:'user',senderThreadId:h.senderThreadId,
  requestedExecution:{providerId:thread.providerId,model:h.model,reasoningLevel:h.reasoningLevel,serviceTier:h.serviceTier,permissionMode:null},queuedMessages:group.map(r=>({...r}))});decisions.push(d);return d.action==='proceed';};
 const held=()=>rows.filter(r=>r.waitingOn);
 const queued=(r:Row)=>{r.heldAt=now;r.waitingOn={kind:'plugin',pluginId};for(const h of handlers['message.queued']??[])h({entry:{...r}});};
 const bb={pluginId,
  events:{on:(event:string,handler:(p:any)=>void)=>{(handlers[event]??=[]).push(handler);}},
  experimental_hooks:{on:(_hook:string,handler:(ctx:any)=>any)=>{hook=handler;},recheck:async()=>{recheckTimes.push(now);
   const head=rows[0];if(!head?.waitingOn||now-head.heldAt<(opts.pace??1000))return;
   const group=[head];for(let i=0;rows[i]?.groupWithNext&&rows[i+1];i++)group.push(rows[i+1]!);
   if(hook?decide(group):group.every(release)){for(const r of group){rows.splice(rows.indexOf(r),1);lastExec={model:r.model,reasoningLevel:r.reasoningLevel,serviceTier:r.serviceTier};}}
   else for(const r of group)queued(r);
  }},
  sdk:{threads:{
   get:async({threadId}:{threadId:string})=>{maybeFail('get');if(threadId!==thread.id)throw http(404,'Thread not found','thread_not_found');return {...thread};},
   defaultExecutionOptions:async()=>{maybeFail('defaultExecutionOptions');return lastExec?{...lastExec,model:thread.model??lastExec.model,reasoningLevel:thread.reasoningLevel??lastExec.reasoningLevel,permissionMode:'auto',source:'thread'}:null;},
   update:async({threadId,model,reasoningLevel}:{threadId:string;model:string;reasoningLevel:string})=>{maybeFail('update');if(threadId!==thread.id)throw http(404,'Thread not found','thread_not_found');thread.model=model;thread.reasoningLevel=reasoningLevel;return {...thread};},
   queue:{list:async()=>held().map(r=>({...r}))},
   queuedMessages:{
    list:async()=>rows.map(r=>({...r})),
    update:async(a:{queuedMessageId:string;expectedUpdatedAt:number}&Exec)=>{maybeFail('qupdate');
     const r=rows.find(x=>x.id===a.queuedMessageId);if(!r)throw http(404,'Queued message not found');
     if(r.updatedAt!==a.expectedUpdatedAt)throw http(409,'Queued message changed since editing began');
     const i=rows.indexOf(r),inGroup=(i>0&&rows[i-1]!.groupWithNext)||r.groupWithNext;
     if(inGroup)throw http(409,'This queued message is grouped with messages that use different execution options; ungroup it first');
     Object.assign(r,{model:a.model,reasoningLevel:a.reasoningLevel,serviceTier:a.serviceTier,updatedAt:++stamp});return {...r};},
    setGroupBoundary:async(a:{expectedGroupedPrefixQueuedMessageIds:string[];groupBoundaryQueuedMessageId:string})=>{maybeFail('group');
     const b=rows.findIndex(r=>r.id===a.groupBoundaryQueuedMessageId);if(b<0)throw http(404,'Queued message not found');
     if(rows.slice(0,b+1).map(r=>r.id).join()!==a.expectedGroupedPrefixQueuedMessageIds.join())throw http(409,'Queued message order changed');
     if(b>0&&rows.slice(0,b+1).some(r=>!same(r,rows[0]!)))throw http(409,'Queued messages with different execution options cannot be grouped');
     rows.forEach((r,i)=>{const g=i<b;if(r.groupWithNext!==g){r.groupWithNext=g;r.updatedAt=++stamp;}});return rows.map(r=>({...r}));},
   },
  }},
 };
 const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;},schedule:(fn:()=>void,ms:number)=>{const t={at:now+ms,fn};timers.push(t);return()=>{timers.splice(timers.indexOf(t),1);};}};
 const add=(id:string,exec:Exec,over:Partial<Row>={})=>{const r:Row={id,threadId:'thr_1',...exec,groupWithNext:false,updatedAt:++stamp,senderThreadId:null,waitingOn:null,heldAt:0,...over};rows.push(r);return r;};
 const runTimers=async()=>{const due=timers.splice(0);for(const t of due){now=Math.max(now,t.at);t.fn();}};
 return {bb,rows,thread,clock,add,decisions,dispatch:(exec:Exec,id='q'+(++stamp))=>{const r=add(id,exec);if(hook&&decide([r])){rows.splice(rows.indexOf(r),1);lastExec={...exec};}else queued(r);return r;},queued,emitQueued:(entry:Row)=>{for(const h of handlers['message.queued']??[])h({entry});},emit:(event:string,payload:unknown)=>{for(const h of handlers[event]??[])h(payload);},failNext,recheckTimes,timers,runTimers,setWant:(f:()=>Exec)=>{want=f;},rewrittenIds,get now(){return now;},set lastExec(v:Exec|null){lastExec=v;}};
}
