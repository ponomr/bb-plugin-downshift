import {test} from 'node:test';
import assert from 'node:assert/strict';
import {experimental_BbHttpError as BbHttpError} from '@get-bb/plugin-sdk';
import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import {Journal,type ThreadRecord} from '../lib/journal';
import {Reconciler} from '../lib/reconciler';

const pluginId='downshift';
const profile={model:'small',reasoningLevel:'low',serviceTier:'default'};
const main={model:'main',reasoningLevel:'high',serviceTier:'priority'};
type Exec=typeof profile;
type Row=Exec&{id:string;threadId:string;groupWithNext:boolean;updatedAt:number;senderThreadId:string|null;waitingOn:{kind:'plugin';pluginId:string}|null;heldAt:number};
const http=(status:number,message:string,code='invalid_request')=>new BbHttpError({status,code,message:`HTTP ${status}: ${message}`,body:{code,message}});
const same=(a:Exec,b:Exec)=>a.model===b.model&&a.reasoningLevel===b.reasoningLevel&&a.serviceTier===b.serviceTier;

/** A small model of BB's queue: CAS, group rules, setGroupBoundary semantics, paced recheck. */
function fakeBb(opts:{pace?:number;threadExec?:Exec|null;provider?:string}={}){
 let now=1_000_000,stamp=1;const rows:Row[]=[],timers:{at:number;fn:()=>void}[]=[],handlers:Record<string,((p:any)=>void)[]>={};
 const thread={id:'thr_1',providerId:opts.provider??'claude-code',model:opts.threadExec?.model??null,reasoningLevel:opts.threadExec?.reasoningLevel??null};
 let lastExec:Exec|null=opts.threadExec??null;
 const fail:Record<string,(()=>Error|null)[]>={};const failNext=(path:string,...errors:(Error|null)[])=>{(fail[path]??=[]).push(...errors.map(e=>()=>e));};
 const maybeFail=(path:string)=>{const next=fail[path]?.shift()?.();if(next)throw next;};
 const recheckTimes:number[]=[];
 const release=(r:Row)=>same(r,want())||(rewrittenIds.has(r.id)&&r.model===want().model&&r.reasoningLevel===want().reasoningLevel);
 let want=()=>profile;const rewrittenIds=new Set<string>();
 const held=()=>rows.filter(r=>r.waitingOn);
 const queued=(r:Row)=>{r.heldAt=now;r.waitingOn={kind:'plugin',pluginId};for(const h of handlers['message.queued']??[])h({entry:{...r}});};
 const bb={pluginId,
  events:{on:(event:string,handler:(p:any)=>void)=>{(handlers[event]??=[]).push(handler);}},
  experimental_hooks:{on:()=>{},recheck:async()=>{recheckTimes.push(now);
   const head=rows[0];if(!head?.waitingOn||now-head.heldAt<(opts.pace??1000))return;
   const group=[head];for(let i=0;rows[i]?.groupWithNext&&rows[i+1];i++)group.push(rows[i+1]!);
   if(group.every(release)){for(const r of group){rows.splice(rows.indexOf(r),1);lastExec={model:r.model,reasoningLevel:r.reasoningLevel,serviceTier:r.serviceTier};}}
   else for(const r of group)queued(r);
  }},
  sdk:{threads:{
   get:async({threadId}:{threadId:string})=>{maybeFail('get');if(threadId!==thread.id)throw http(404,'Thread not found','thread_not_found');return {...thread};},
   defaultExecutionOptions:async()=>{maybeFail('defaultExecutionOptions');return lastExec?{...lastExec,model:thread.model??lastExec.model,reasoningLevel:thread.reasoningLevel??lastExec.reasoningLevel,permissionMode:'auto',source:'thread'}:null;},
   update:async({model,reasoningLevel}:{model:string;reasoningLevel:string})=>{maybeFail('update');thread.model=model;thread.reasoningLevel=reasoningLevel;return {...thread};},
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
 return {bb,rows,thread,clock,add,queued,emitQueued:(entry:Row)=>{for(const h of handlers['message.queued']??[])h({entry});},failNext,recheckTimes,timers,runTimers,setWant:(f:()=>Exec)=>{want=f;},rewrittenIds,get now(){return now;},set lastExec(v:Exec|null){lastExec=v;}};
}
async function setup(f:ReturnType<typeof fakeBb>,{enabled=true,generation=1}={}){
 const journal=await Journal.load(createFakePluginHost({pluginId}).bb.storage.kv);
 const state={enabled,generation};
 const r=new Reconciler({bb:f.bb as any,journal,providerId:'claude-code',profile,enabled:()=>state.enabled,generation:()=>state.generation,clock:f.clock});
 r.start();
 return {r,journal,state};
}
const record=(stage:ThreadRecord['stage'],original:Exec=main,generation=1):ThreadRecord=>({providerId:'claude-code',original,generation,stage});

test('a held group of two is split, rewritten, regrouped and released as one turn (KTD4)',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 const a=f.add('q1',main,{groupWithNext:true}),b=f.add('q2',main);
 f.queued(a);f.queued(b);await r.idle();
 assert.equal(f.rows.length,0);assert.deepEqual(f.thread,{id:'thr_1',providerId:'claude-code',model:'small',reasoningLevel:'low'});
 assert.ok(r.rewritten('q1')&&r.rewritten('q2'));
});
test('when regrouping is refused both rows stay rewritten and are released',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 const a=f.add('q1',main,{groupWithNext:true}),b=f.add('q2',main);
 f.failNext('group',null,http(409,'Queued message order changed'));
 f.queued(a);f.queued(b);await r.idle();
 assert.equal(f.rows.length,0);
});
test('F1: records the original, pins, rewrites and rechecks no earlier than 1.2 s after the event',async()=>{
 const f=fakeBb({threadExec:main});const {r,journal}=await setup(f);
 const row=f.add('q1',{...main,model:'explicit'});const t0=f.now;f.queued(row);await r.idle();
 assert.deepEqual(journal.thread('thr_1'),record('pinned'));
 assert.equal(f.thread.model,'small');assert.equal(f.rows.length,0);
 assert.ok(f.recheckTimes[0]!-t0>=1200,`recheck at +${f.recheckTimes[0]!-t0}ms`);
});
test('a paced first recheck is followed by a re-list and a second recheck that releases',async()=>{
 const f=fakeBb({threadExec:main,pace:1500});const {r}=await setup(f);
 f.queued(f.add('q1',main));await r.idle();
 assert.equal(f.rows.length,0);assert.ok(f.recheckTimes.length>=2);
});
test('AE5: a thread with no prior turn records the held row as its original',async()=>{
 const f=fakeBb({threadExec:null});const {r,journal}=await setup(f);
 f.queued(f.add('q1',main));await r.idle();
 assert.deepEqual(journal.thread('thr_1')?.original,main);assert.equal(f.rows.length,0);
});
test('an event for a row held by another plugin is ignored',async()=>{
 const f=fakeBb({threadExec:main});const {r,journal}=await setup(f);
 const row=f.add('q1',main,{waitingOn:{kind:'plugin',pluginId:'other'}});
 f.emitQueued({...row});await r.idle();
 assert.equal(journal.thread('thr_1'),undefined);assert.equal(f.thread.model,'main');assert.equal(f.recheckTimes.length,0);
});
test('AE3: a model the host does not offer keeps the row held with a reason, and a later success releases it',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 f.failNext('update',http(400,"Model \"small\" is not available in this thread's claude-code model catalog. Choose a model offered by claude-code."));
 f.queued(f.add('q1',main));await r.idle();
 assert.equal(f.rows.length,1);assert.equal(r.reason('thr_1'),'Downshift model small is not offered on this host');
 assert.deepEqual(r.issues().unavailable,[{threadId:'thr_1',reason:'Downshift model small is not offered on this host'}]);
 assert.equal(f.timers.length,1);await f.runTimers();await r.idle();
 assert.equal(f.rows.length,0);assert.equal(r.reason('thr_1'),undefined);
});
test('a 503 catalog outage stores the host reason and retries after backoff; events during backoff do not hammer',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 f.failNext('update',http(503,'Unable to load claude-code models to validate the change. Try again once the host is connected.','model_catalog_unavailable'));
 f.queued(f.add('q1',main));await r.idle();
 assert.equal(r.reason('thr_1'),"Downshift is waiting for this thread's host");
 const rechecks=f.recheckTimes.length;f.queued(f.rows[0]!);await r.idle();assert.equal(f.recheckTimes.length,rechecks);
 await f.runTimers();await r.idle();assert.equal(f.rows.length,0);
});
test('a stale CAS re-lists and succeeds; a 404 row is dropped without error',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 f.failNext('qupdate',http(409,'Queued message changed since editing began'));
 f.queued(f.add('q1',main));await r.idle();assert.equal(f.rows.length,0);
 const g=fakeBb({threadExec:main});const s=await setup(g);
 g.failNext('qupdate',http(404,'Queued message not found'));
 g.queued(g.add('q1',main));await s.r.idle();assert.equal(s.r.reason('thr_1'),undefined);
});
test('on start a sweep finds rows held before the reload',async()=>{
 const f=fakeBb({threadExec:main});const row=f.add('q1',main,{waitingOn:{kind:'plugin',pluginId},heldAt:1});void row;
 const {r}=await setup(f);await r.sweep();await r.idle();
 assert.equal(f.rows.length,0);
});
test('R8: a record from an earlier ON period on a thread changed by hand while OFF is refreshed, keeping the tier',async()=>{
 const f=fakeBb({threadExec:{model:'hand',reasoningLevel:'medium',serviceTier:'default'}});const {r,journal}=await setup(f,{generation:3});
 await journal.putThread('thr_1',record('awaitingFirstTurn',main,1));
 f.queued(f.add('q1',{model:'hand',reasoningLevel:'medium',serviceTier:'default'}));await r.idle();
 assert.deepEqual(journal.thread('thr_1'),record('pinned',{model:'hand',reasoningLevel:'medium',serviceTier:'priority'},3));
});
test('ON, OFF, ON with no turn between, then OFF: the recorded original tier survives',async()=>{
 const f=fakeBb({threadExec:main});const {r,journal,state}=await setup(f);
 f.queued(f.add('q1',main));await r.idle();
 state.enabled=false;state.generation=2;await journal.putThread('thr_1',{...journal.thread('thr_1')!,stage:'restorePending'});
 await r.enqueue('thr_1');assert.equal(journal.thread('thr_1')?.stage,'awaitingFirstTurn');assert.equal(f.thread.model,'main');
 state.enabled=true;state.generation=3;f.queued(f.add('q2',{...main,serviceTier:'default'}));await r.idle();
 assert.deepEqual(journal.thread('thr_1')?.original,main);
 state.enabled=false;state.generation=4;await journal.putThread('thr_1',{...journal.thread('thr_1')!,stage:'restorePending'});
 await r.enqueue('thr_1');assert.deepEqual(journal.thread('thr_1'),record('awaitingFirstTurn',main,3));
});
test('OFF: a held row on a restorePending thread is pinned back and rewritten to the full original',async()=>{
 const f=fakeBb({threadExec:profile});const {r,journal}=await setup(f,{enabled:false,generation:2});
 f.setWant(()=>main);
 await journal.putThread('thr_1',record('restorePending'));
 f.queued(f.add('q1',profile));await r.idle();
 assert.equal(f.thread.model,'main');assert.equal(f.rows.length,0);assert.equal(journal.thread('thr_1')?.stage,'awaitingFirstTurn');
});
test('release stops timers and ignores later events',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 f.failNext('update',http(503,'down','model_catalog_unavailable'));
 f.queued(f.add('q1',main));await r.idle();assert.equal(f.timers.length,1);
 r.release();assert.equal(f.timers.length,0);
 f.queued(f.rows[0]!);await r.idle();assert.equal(f.rows.length,1);
});
