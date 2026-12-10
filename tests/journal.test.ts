import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import {Journal,switchKey,threadKey,type ThreadRecord} from '../lib/journal';

const original={model:'main-model',reasoningLevel:'high',serviceTier:'priority'};
const record=(stage:ThreadRecord['stage'],generation=1):ThreadRecord=>({providerId:'claude-code',original,generation,stage});
const kv=()=>createFakePluginHost({pluginId:'downshift'}).bb.storage.kv;

test('a thread record and the switch survive a reload unchanged',async()=>{
 const store=kv(),journal=await Journal.load(store);
 assert.deepEqual(journal.switch,{enabled:false,generation:0,configurationId:null,results:[]});
 await journal.setSwitch({enabled:true,expectedGeneration:0,requestId:'a',configurationId:'cfg'});
 await journal.putThread('thr_1',record('pinned'));
 const reloaded=await Journal.load(store);
 assert.deepEqual(reloaded.thread('thr_1'),record('pinned'));
 assert.equal(reloaded.switch.enabled,true);assert.equal(reloaded.switch.generation,1);assert.equal(reloaded.switch.configurationId,'cfg');
});
test('a corrupt thread entry loads as absent and the rest still loads',async()=>{
 const store=kv();
 await store.set(threadKey('thr_bad'),{original:'nope'});
 await store.set(threadKey('thr_ok'),record('restorePending'));
 await store.set(switchKey,{enabled:'yes'});
 const journal=await Journal.load(store);
 assert.equal(journal.thread('thr_bad'),undefined);
 assert.deepEqual(journal.thread('thr_ok'),record('restorePending'));
 assert.equal(journal.switch.enabled,false);
 assert.deepEqual(journal.threads().map(([id])=>id),['thr_ok']);
});
test('a repeated request ID returns the stored result without bumping the generation',async()=>{
 const journal=await Journal.load(kv());
 const first=await journal.setSwitch({enabled:true,expectedGeneration:0,requestId:'req',configurationId:'cfg'});
 const again=await journal.setSwitch({enabled:true,expectedGeneration:0,requestId:'req',configurationId:'cfg'});
 assert.equal(first.repeated,false);assert.equal(again.repeated,true);assert.deepEqual(again.result,first.result);assert.equal(journal.switch.generation,1);
 await assert.rejects(journal.setSwitch({enabled:false,expectedGeneration:0,requestId:'other',configurationId:'cfg'}),(e:any)=>e.code==='execution_policy_conflict');
 assert.equal(journal.switch.generation,1);
});
test('stages move to deletion and leave no key behind',async()=>{
 const store=kv(),journal=await Journal.load(store);
 for(const stage of ['pinned','restorePending','awaitingFirstTurn'] as const){await journal.putThread('thr_1',record(stage));assert.equal((await Journal.load(store)).thread('thr_1')?.stage,stage);}
 await journal.deleteThread('thr_1');
 assert.equal(journal.thread('thr_1'),undefined);
 assert.deepEqual((await store.list(threadKey(''))),[]);
});
test('memory changes only after the KV write resolves',async()=>{
 const store=kv();let fail=false;
 const flaky={...store,get:store.get.bind(store),list:store.list.bind(store),delete:store.delete.bind(store),set:async(key:string,value:unknown)=>{if(fail)throw Error('disk full');return store.set(key,value);}};
 const journal=await Journal.load(flaky);await journal.putThread('thr_1',record('pinned'));
 fail=true;
 await assert.rejects(journal.putThread('thr_1',record('restorePending')),/disk full/);
 await assert.rejects(journal.setSwitch({enabled:true,expectedGeneration:0,requestId:'x',configurationId:'cfg'}),/disk full/);
 assert.equal(journal.thread('thr_1')?.stage,'pinned');assert.equal(journal.switch.generation,0);
});
test('journal keys cannot collide with configuration or automatic keys',()=>{
 for(const key of [switchKey,threadKey('configuration-v1'),threadKey('automatic-v2:x')])assert.ok(!/^(configuration-v1|automatic-v\d)/.test(key));
});
