import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import {registerDispatchHook} from '../lib/dispatch-decision';
import {Journal,SwitchConflictError,switchKey,threadKey,type ThreadRecord} from '../lib/journal';
import {StockController} from '../lib/stock-controller';
import type {Configuration} from '../lib/configuration';
import {fakeBb,http,main,pluginId,profile} from './fake-bb';

const config:Configuration={version:1,providerId:'claude-code',primaryModel:'main',profile,autoEnabled:false};
const record=(stage:ThreadRecord['stage'],original=main,generation=1):ThreadRecord=>({providerId:'claude-code',original,generation,stage});
type Kv=ReturnType<typeof createFakePluginHost>['bb']['storage']['kv'];
async function setup(f:ReturnType<typeof fakeBb>,seed:{enabled?:boolean;generation?:number;records?:[string,ThreadRecord][]}={},kv:Kv=createFakePluginHost({pluginId}).bb.storage.kv){
 if(seed.generation!==undefined)await kv.set(switchKey,{enabled:!!seed.enabled,generation:seed.generation,configurationId:null,results:[]});
 for(const [id,r] of seed.records??[])await kv.set(threadKey(id),r);
 const journal=await Journal.load(kv);
 const c=new StockController({bb:f.bb as any,journal,configuration:config,clock:f.clock});
 registerDispatchHook(f.bb as any,()=>c.snapshot());c.start();await c.idle();
 return {c,journal,kv};
}
const op=(enabled:boolean,expectedGeneration:number)=>({enabled,expectedGeneration,requestId:crypto.randomUUID()});
const settle=async(c:StockController)=>{for(let i=0;i<5;i++){await c.idle();await new Promise<void>(r=>setImmediate(r));}};

test('ON goes straight from off to on and bumps the generation; a repeated request ID returns the same switch',async()=>{
 const f=fakeBb({threadExec:main}),{c}=await setup(f);
 assert.equal(c.status().phase,'off');
 const input=op(true,0),on=await c.set(input);
 assert.equal(on.phase,'on');assert.equal(on.generation,1);assert.equal(on.enabled,true);
 assert.equal((await c.set(input)).generation,1);
});
test('a stale generation is refused with the conflict code',async()=>{
 const f=fakeBb(),{c}=await setup(f);
 await assert.rejects(c.set(op(true,3)),(e:unknown)=>e instanceof SwitchConflictError&&e.code==='execution_policy_conflict');
});
test('F1 through the real hook: a main-model turn while ON waits, is rewritten and runs on Downshift',async()=>{
 const f=fakeBb({threadExec:main}),{c,journal}=await setup(f);await c.set(op(true,0));
 f.dispatch(main);assert.equal(f.decisions[0].action,'wait');assert.match(f.decisions[0].reason,/Downshift is switching this thread to small/);
 await settle(c);
 assert.equal(f.rows.length,0);assert.equal(f.decisions.at(-1).action,'proceed');
 assert.deepEqual(journal.thread('thr_1'),record('pinned',main,1));
 const s=c.status();assert.equal(s.eligible,1);assert.equal(s.ready,1);
 f.dispatch(profile);assert.equal(f.decisions.at(-1).action,'proceed','a turn already on the profile proceeds at once');
});
test('AE4: OFF pins the recorded model back; the next turn is held only to restore the tier, then the record clears',async()=>{
 const f=fakeBb({threadExec:{model:'other',reasoningLevel:'low',serviceTier:'default'}});
 const {c,journal,kv}=await setup(f,{enabled:true,generation:1,records:[['thr_1',record('pinned')]]});
 f.thread.model='other';
 const off=await c.set(op(false,1));assert.equal(off.phase,'disabling');await settle(c);
 assert.equal(f.thread.model,'main');assert.equal(f.thread.reasoningLevel,'high');
 assert.equal(journal.thread('thr_1')?.stage,'awaitingFirstTurn');assert.equal(c.status().phase,'off');
 f.dispatch({model:'main',reasoningLevel:'high',serviceTier:'default'});assert.equal(f.decisions.at(-1).action,'wait');
 await settle(c);
 assert.equal(f.decisions.at(-1).action,'proceed');assert.equal(f.rows.length,0);
 assert.equal(journal.thread('thr_1'),undefined);assert.equal(await kv.get(threadKey('thr_1')),undefined);
});
test('AE6: OFF during a host outage reports disabling with the thread unavailable, holds its turn, then finishes',async()=>{
 const f=fakeBb({threadExec:profile});
 const {c,journal}=await setup(f,{enabled:true,generation:1,records:[['thr_1',record('pinned')]]});
 f.failNext('update',http(503,'Unable to load claude-code models to validate the change. Try again once the host is connected.','model_catalog_unavailable'));
 await c.set(op(false,1));await settle(c);
 let s=c.status();assert.equal(s.phase,'disabling');assert.deepEqual(s.unavailable,[{threadId:'thr_1',reason:"Downshift is waiting for this thread's host"}]);
 f.dispatch(profile);assert.equal(f.decisions.at(-1).action,'wait');assert.equal(f.decisions.at(-1).reason,"Downshift is waiting for this thread's host");
 await f.runTimers();await settle(c);
 s=c.status();assert.equal(s.phase,'off');assert.deepEqual(s.unavailable,[]);
 assert.equal(f.rows.length,0);assert.equal(f.decisions.at(-1).action,'proceed');assert.equal(journal.thread('thr_1'),undefined);
 assert.equal(f.thread.model,'main');
});
test('R11: ON, plugin reload, then OFF restores the thread recorded before the reload',async()=>{
 const kv=createFakePluginHost({pluginId}).bb.storage.kv;
 const f=fakeBb({threadExec:main}),first=await setup(f,{},kv);await first.c.set(op(true,0));
 f.dispatch(main);await settle(first.c);assert.equal(f.thread.model,'small');
 first.c.release();
 const g=fakeBb({threadExec:profile});g.thread.model='small';g.thread.reasoningLevel='low';
 const second=await setup(g,{},kv);
 assert.equal(second.c.status().phase,'on');assert.deepEqual(second.journal.thread('thr_1'),record('pinned',main,1));
 await second.c.set(op(false,1));await settle(second.c);
 assert.equal(g.thread.model,'main');assert.equal(g.thread.reasoningLevel,'high');assert.equal(second.c.status().phase,'off');
});
test('a reload while disabling resumes the restore without a new switch request',async()=>{
 const f=fakeBb({threadExec:profile});
 const {c}=await setup(f,{enabled:false,generation:2,records:[['thr_1',record('restorePending')]]});
 await settle(c);assert.equal(f.thread.model,'main');assert.equal(c.status().phase,'off');
});
test('a deleted thread drops its record so OFF can finish',async()=>{
 const f=fakeBb(),{c,journal}=await setup(f,{enabled:true,generation:1,records:[['thr_gone',record('pinned')]]});
 await c.set(op(false,1));await settle(c);
 assert.equal(journal.thread('thr_gone'),undefined);assert.equal(c.status().phase,'off');
});
test('release during a failing pass stops its retry and keeps the journal',async()=>{
 const f=fakeBb({threadExec:profile}),{c,kv}=await setup(f,{enabled:true,generation:1,records:[['thr_1',record('pinned')]]});
 f.failNext('update',http(503,'Unable to load models. Try again once the host is connected.','model_catalog_unavailable'));
 await c.set(op(false,1));await settle(c);assert.equal(f.timers.length,1);
 let notified=0;c.subscribe(()=>notified++);
 c.release();assert.equal(f.timers.length,0);
 f.queued(f.add('q9',profile));await settle(c);assert.equal(notified,0);
 assert.equal(((await kv.get(threadKey('thr_1'))) as ThreadRecord).stage,'restorePending');
 await assert.rejects(c.set(op(true,2)),/unloaded/);
});
