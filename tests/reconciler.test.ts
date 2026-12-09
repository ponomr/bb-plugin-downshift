import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import {Journal,type ThreadRecord} from '../lib/journal';
import {Reconciler} from '../lib/reconciler';
import {fakeBb,http,main,pluginId,profile,type Exec} from './fake-bb';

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
test('consecutive failed passes back off 2 s, 4 s, 8 s; a success resets the count',{timeout:5_000},async()=>{
 const f=fakeBb({threadExec:main});const delays:number[]=[],schedule=f.clock.schedule;
 f.clock.schedule=(fn,ms)=>{delays.push(ms);return schedule(fn,ms);};
 const {r}=await setup(f);
 const down=http(503,'down','model_catalog_unavailable');
 f.failNext('update',down,down,down);
 f.queued(f.add('q1',main));await r.idle();
 for(let i=0;i<3;i++){await f.runTimers();await r.idle();}
 assert.deepEqual(delays,[2_000,4_000,8_000]);assert.equal(f.rows.length,0);assert.equal(r.reason('thr_1'),undefined);
 f.failNext('qupdate',down);f.queued(f.add('q2',main));await r.idle();
 assert.deepEqual(delays.at(-1),2_000);
});
test('OFF: a retry after the pin was restored still rewrites rows composed on the Downshift pin to the full original',{timeout:5_000},async()=>{
 const f=fakeBb({threadExec:profile});const {r,journal}=await setup(f,{enabled:false,generation:2});
 f.setWant(()=>main);
 await journal.putThread('thr_1',record('restorePending'));
 f.failNext('qupdate',http(500,'boom'));
 f.queued(f.add('q1',profile));await r.idle();
 assert.equal(journal.thread('thr_1')?.stage,'awaitingFirstTurn');assert.equal(f.rows.length,1);assert.equal(f.rows[0]!.model,'small');
 await f.runTimers();await r.idle();
 assert.equal(f.rows.length,0);assert.equal(f.thread.model,'main');
});
test('release stops timers and ignores later events',async()=>{
 const f=fakeBb({threadExec:main});const {r}=await setup(f);
 f.failNext('update',http(503,'down','model_catalog_unavailable'));
 f.queued(f.add('q1',main));await r.idle();assert.equal(f.timers.length,1);
 r.release();assert.equal(f.timers.length,0);
 f.queued(f.rows[0]!);await r.idle();assert.equal(f.rows.length,1);
});
