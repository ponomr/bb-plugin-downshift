import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFakePluginHost,makeMessageDispatchHookContext} from '@get-bb/plugin-sdk/testing';
import {decide,registerDispatchHook,type DispatchSnapshot} from '../lib/dispatch-decision';
import type {ThreadRecord} from '../lib/journal';

const profile={model:'small',reasoningLevel:'low',serviceTier:'default'};
const original={model:'main',reasoningLevel:'high',serviceTier:'priority'};
function snapshot(over:Partial<{loaded:boolean;enabled:boolean;record:ThreadRecord;rewritten:string[];reason:string}>={}){
 const dropped:string[]=[];
 const s:DispatchSnapshot={providerId:'claude-code',profile,loaded:over.loaded??true,enabled:over.enabled??true,
  record:()=>over.record,rewritten:id=>(over.rewritten??[]).includes(id),reason:()=>over.reason,drop:id=>{dropped.push(id);}};
 return {s,dropped};
}
const ctx=(exec:Partial<typeof profile>={},over:Parameters<typeof makeMessageDispatchHookContext>[0]={})=>makeMessageDispatchHookContext({
 thread:{id:'thr_1',providerId:'claude-code'},attempt:'start-turn',requestedExecution:{providerId:'claude-code',...exec},queuedMessages:[{id:'q1'}],...over});
const record=(stage:ThreadRecord['stage']):ThreadRecord=>({providerId:'claude-code',original,generation:1,stage});
const action=(r:ReturnType<typeof decide>)=>r.decision.action;

test('another provider proceeds whether ON or OFF (R10)',()=>{
 for(const enabled of [true,false])assert.equal(action(decide(ctx(original,{thread:{id:'thr_1',providerId:'codex'}}),snapshot({enabled}).s)),'proceed');
 assert.equal(action(decide(ctx(original),null)),'proceed');
});
test('ON: a full match proceeds with no side effect',()=>{
 const {s,dropped}=snapshot();const r=decide(ctx(profile),s);assert.equal(action(r),'proceed');assert.equal(r.drop,undefined);assert.deepEqual(dropped,[]);
});
test('ON: an explicit main model, a cross-thread pick and a tier-only difference all wait (AE1, AE2, KTD9)',()=>{
 const {s}=snapshot();
 for(const c of [ctx(original),ctx(original,{senderThreadId:'thr_other',initiator:'agent'}),ctx({...profile,serviceTier:'priority'})]){
  const r=decide(c,s);assert.equal(r.decision.action,'wait');assert.match((r.decision as {reason:string}).reason,/Downshift is switching this thread to small/);
 }
 assert.match((decide(ctx(original),snapshot({reason:'Downshift is waiting for this thread\'s host'}).s).decision as {reason:string}).reason,/waiting for this thread's host/);
});
test('ON: a rewritten row proceeds when BB resolved the tier to default',()=>{
 assert.equal(action(decide(ctx({...profile,serviceTier:'priority'}),snapshot({rewritten:['q1']}).s)),'proceed');
 assert.equal(action(decide(ctx({...profile,model:'main'}),snapshot({rewritten:['q1']}).s)),'wait');
 assert.equal(action(decide(ctx({...profile,serviceTier:'priority'},{queuedMessages:[{id:'q1'},{id:'q2'}]}),snapshot({rewritten:['q1']}).s)),'wait');
});
test('join-turn proceeds while ON (AE8)',()=>{assert.equal(action(decide(ctx(original,{attempt:'join-turn'}),snapshot().s)),'proceed');});
test('before the journal loads the configured provider waits and others proceed',()=>{
 const {s}=snapshot({loaded:false});
 assert.equal((decide(ctx(profile),s).decision as {reason:string}).reason,'Downshift is starting');
 assert.equal(action(decide(ctx(profile,{thread:{id:'thr_1',providerId:'codex'}}),s)),'proceed');
});
test('OFF: no record proceeds; pinned or restorePending wait unless the turn matches the original (R9)',()=>{
 assert.equal(action(decide(ctx(profile),snapshot({enabled:false}).s)),'proceed');
 for(const stage of ['pinned','restorePending'] as const){
  const {s}=snapshot({enabled:false,record:record(stage)});
  const r=decide(ctx(profile),s);assert.equal(r.decision.action,'wait');assert.match((r.decision as {reason:string}).reason,/restoring this thread's original model/);
  assert.equal(action(decide(ctx(original),s)),'proceed');assert.equal(decide(ctx(original),s).drop,undefined);
 }
});
test('OFF: awaitingFirstTurn proceeds on the original tier and drops the record, even for a third model (F3)',()=>{
 for(const exec of [original,{...original,model:'third',reasoningLevel:'medium'}]){
  const {s,dropped}=snapshot({enabled:false,record:record('awaitingFirstTurn')});
  const r=decide(ctx(exec),s);assert.equal(action(r),'proceed');assert.equal(r.drop,'thr_1');assert.deepEqual(dropped,[]);
 }
 assert.equal(action(decide(ctx({...original,serviceTier:'default'}),snapshot({enabled:false,record:record('awaitingFirstTurn')}).s)),'wait');
});
test('OFF: an awaitingFirstTurn turn still on the Downshift model and reasoning waits for the rewrite',()=>{
 const {s,dropped}=snapshot({enabled:false,record:record('awaitingFirstTurn')});
 const r=decide(ctx({...profile,serviceTier:original.serviceTier}),s);
 assert.equal(action(r),'wait');assert.equal(r.drop,undefined);assert.deepEqual(dropped,[]);
 const same={providerId:'claude-code',original:{...profile},generation:1,stage:'awaitingFirstTurn' as const};
 assert.equal(action(decide(ctx(profile),snapshot({enabled:false,record:same}).s)),'proceed');
});
test('a failed journal load holds with its cause as the reason',()=>{
 const s={...snapshot({loaded:false}).s,reason:()=>'Downshift could not load its journal: disk failed'};
 assert.match((decide(ctx(profile),s).decision as {reason:string}).reason,/could not load its journal/);
});
test('the registered handler turns a throwing decision into a Downshift wait and drops records it proceeds past',async()=>{
 const host=createFakePluginHost({pluginId:'downshift'});
 let current:DispatchSnapshot|null=null;
 registerDispatchHook(host.bb,()=>current);
 const handler=host.harness.inspection.registrations.hooks['message.dispatch']!;
 assert.deepEqual(await handler(ctx(original)),{action:'proceed'});
 current={...snapshot().s,reason:()=>{throw Error('boom');}};
 const failed=await handler(ctx(original)) as {action:string;reason:string;recheckAt:number};
 assert.equal(failed.action,'wait');assert.match(failed.reason,/^Downshift could not decide: boom/);assert.ok(failed.recheckAt>Date.now()+20_000);
 const waited=await handler(ctx(original,{thread:{id:'thr_1',providerId:'claude-code'}})) as {action:string};assert.equal(waited.action,'wait');
 const made=snapshot({enabled:false,record:record('awaitingFirstTurn')});current=made.s;
 assert.deepEqual(await handler(ctx(original)),{action:'proceed'});assert.deepEqual(made.dropped,['thr_1']);
});
