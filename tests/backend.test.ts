import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {BbPluginApi} from '@get-bb/plugin-sdk';
import {experimental_scanPublicSdkOnly} from '@get-bb/plugin-sdk/testing';
import plugin from '../server';
import {switchKey} from '../lib/journal';
import {missingStockApis,unsupportedMessage} from '../lib/stock-capability';
import type {Configuration} from '../lib/configuration';
import {configurationId} from '../lib/policy-id';

export const config:Configuration={version:1,providerId:'other-provider',primaryModel:'main-model',profile:{model:'small-model',reasoningLevel:'default',serviceTier:'default'},autoEnabled:false};
const fn=()=>{};
export const stockApis=()=>({experimental_hooks:{on:fn,recheck:fn},events:{on:fn},threads:{update:fn,defaultExecutionOptions:fn,queue:{list:fn},queuedMessages:{list:fn,update:fn,setGroupBoundary:fn}}});
function host(initial:Configuration|null=config,stock:any=stockApis(),storage=new Map<string,unknown>()){
 const handlers:Record<string,(value?:any)=>any>={},cleanup:(()=>void|Promise<void>)[]=[],services:string[]=[],notices:string[]=[],signals:string[]=[],hooks:string[]=[];
 if(initial)storage.set('configuration-v1',initial);
 const model=(id:string)=>({model:id,displayName:id,reasoningDiscovery:'known',supportedReasoningEfforts:[],defaultReasoningEffort:'default'});
 const hookHandlers:Record<string,(ctx:any)=>any>={};
 const hooksApi=stock.experimental_hooks&&{...stock.experimental_hooks,on:(hook:string,handler:(ctx:any)=>any)=>{hooks.push(hook);hookHandlers[hook]=handler;}};
 const kv={get:async(key:string)=>storage.get(key),set:async(key:string,value:unknown)=>{storage.set(key,value);},delete:async(key:string)=>{storage.delete(key);},list:async(prefix='')=>[...storage.keys()].filter(k=>k.startsWith(prefix))};
 const bb={pluginId:'downshift',settings:{define:()=>({})},experimental_hooks:hooksApi,events:stock.events,status:{needsConfiguration:(message:string)=>notices.push(message)},storage:{kv},rpc:{register:(_contract:unknown,value:typeof handlers)=>Object.assign(handlers,value)},realtime:{publish:(channel:string)=>signals.push(channel)},background:{service:(id:string)=>services.push(id)},onDispose:(callback:()=>void|Promise<void>)=>cleanup.push(callback),sdk:{threads:stock.threads,providers:{list:async()=>[{id:'other-provider',displayName:'Other Provider',available:true,maintenance:{usage:true}}],models:async()=>({models:[model('main-model'),model('small-model'),model('another-small-model')],modelLoadError:null})}}};
 return {bb:bb as unknown as BbPluginApi,handlers,services,notices,signals,cleanup,storage,hooks,hookHandlers,kv};
}
const operation=(configuration:Configuration=config)=>({enabled:true,expectedGeneration:0,requestId:'5072ce12-1ad6-4b1d-942c-e106ee17747a',configurationId:configurationId(configuration)});
const generation=(h:ReturnType<typeof host>)=>(h.storage.get(switchKey) as {generation:number}|undefined)?.generation??0;
function missingApiCases(){
 const full=stockApis();
 return [
  {stock:{...full,experimental_hooks:undefined},expected:['experimental_hooks.on','experimental_hooks.recheck']},
  {stock:{...full,threads:{...full.threads,queuedMessages:{list:fn,setGroupBoundary:fn}}},expected:['sdk.threads.queuedMessages.update']},
  {stock:{...full,threads:{...full.threads,queuedMessages:{list:fn,update:fn}}},expected:['sdk.threads.queuedMessages.setGroupBoundary']},
 ];
}
test('stock capability probe names each missing API',()=>{
 const full=stockApis(),probe=(b:any)=>missingStockApis({experimental_hooks:b.experimental_hooks,events:b.events,sdk:{threads:b.threads}} as unknown as BbPluginApi);
 assert.deepEqual(probe(full),[]);
 for(const {stock,expected} of missingApiCases())assert.deepEqual(probe(stock),expected);
 assert.deepEqual(probe({...full,threads:{...full.threads,defaultExecutionOptions:undefined}}),['sdk.threads.defaultExecutionOptions']);
 assert.match(unsupportedMessage(['experimental_hooks.on']),/^Downshift requires BB 0\.51\.0 or newer/);
});
test('older BB without the stock APIs shows the unsupported state and refuses the switch',async()=>{
 for(const {stock} of missingApiCases()){
  const h=host(config,stock);await plugin(h.bb);
  const state=h.handlers.economy_state!();assert.equal(state.available,false);assert.match(state.error,/requires BB 0\.51\.0 or newer/);
  assert.equal(h.notices.length,1);assert.match(h.notices[0]!,/requires BB 0\.51\.0 or newer/);
  await assert.rejects(h.handlers.economy_set!(operation()),(e:any)=>e.code==='conflict'&&/requires BB 0\.51\.0/.test(e.message));
  assert.equal(h.handlers.economy_configuration!().executionSupported,false);assert.deepEqual(h.hooks,[]);assert.equal(h.storage.has(switchKey),false);
 }
});
test('stock BB registers the dispatch hook once and is ready without any companion',async()=>{
 const h=host();await plugin(h.bb);
 assert.deepEqual(h.hooks,['message.dispatch']);assert.equal(h.notices.length,0);
 const state=h.handlers.economy_state!();assert.equal(state.available,true);assert.equal(state.phase,'off');assert.equal(state.error,null);
 assert.equal(h.handlers.economy_configuration!().executionSupported,true);
});
test('BB without the stock APIs still saves the model selection without switching',async()=>{
 const h=host(null,{...stockApis(),experimental_hooks:undefined});await plugin(h.bb);
 assert.deepEqual(await h.handlers.economy_configure!(config),{executionSupported:false,configuration:config});
 assert.deepEqual(h.storage.get('configuration-v1'),config);assert.deepEqual(h.handlers.economy_configuration!(),{executionSupported:false,configuration:config});
 assert.equal(h.handlers.economy_state!().available,false);await assert.rejects(h.handlers.economy_set!(operation()),/requires BB 0\.51\.0/);
 await assert.rejects(h.handlers.economy_configure!({...config,primaryModel:'unknown'}));assert.deepEqual(h.storage.get('configuration-v1'),config);
 const upgraded=host(h.storage.get('configuration-v1') as Configuration);await plugin(upgraded.bb);assert.equal(upgraded.handlers.economy_state!().available,true);
});
test('first install has no implied model; selection uses any available provider and survives reload',async()=>{
 const h=host(null);await plugin(h.bb);
 assert.equal(h.handlers.economy_configuration!().configuration,null);
 assert.equal(h.handlers.economy_state!().profile,null);await assert.rejects(h.handlers.economy_set!(operation()));
 const catalog=await h.handlers.economy_catalog!({providerId:'other-provider'});assert.equal(catalog.models.length,3);assert.equal(catalog.providers[0].usageSupported,true);
 await h.handlers.economy_configure!(config);assert.deepEqual(h.handlers.economy_state!().profile,config.profile);
 assert.deepEqual(h.storage.get('configuration-v1'),config);assert.deepEqual(h.hooks,['message.dispatch']);
 const restarted=host(h.storage.get('configuration-v1') as Configuration);await plugin(restarted.bb);assert.equal(restarted.handlers.economy_state!().configurationId,configurationId(config));
});
test('a switch is durable, publishes a change, and nothing mutates after disposal',async()=>{
 const storage=new Map<string,unknown>(),h=host(config,stockApis(),storage);await plugin(h.bb);
 const on=await h.handlers.economy_set!(operation());assert.equal(on.enabled,true);assert.equal(on.phase,'on');assert.equal(on.generation,1);assert.ok(h.signals.length>=1);
 assert.equal((await h.handlers.economy_set!(operation())).generation,1,'a repeated request ID returns the same switch');
 for(const dispose of h.cleanup)await dispose();
 await assert.rejects(h.handlers.economy_set!({...operation(),enabled:false,expectedGeneration:1,requestId:crypto.randomUUID()}));assert.equal(generation(h),1);
 const reloaded=host(null,stockApis(),storage);await plugin(reloaded.bb);assert.equal(reloaded.handlers.economy_state!().enabled,true,'the switch survives a reload (R11)');
});
test('a stale generation is refused with conflict',async()=>{
 const h=host();await plugin(h.bb);
 await assert.rejects(h.handlers.economy_set!({...operation(),expectedGeneration:4}),(e:any)=>e.code==='conflict'&&/another window/.test(e.message));assert.equal(generation(h),0);
});
test('changing profiles requires OFF; stale switch requests cannot target a newly configured profile',async()=>{
 const h=host();await plugin(h.bb);const next={...config,profile:{...config.profile,model:'another-small-model'}};
 await h.handlers.economy_set!(operation());await assert.rejects(h.handlers.economy_configure!(next),/Turn Downshift off/);
 await h.handlers.economy_set!({...operation(),enabled:false,expectedGeneration:1,requestId:crypto.randomUUID()});await h.handlers.economy_configure!(next);
 await assert.rejects(h.handlers.economy_set!({...operation(),expectedGeneration:2}),/model selection changed/);assert.equal(generation(h),2);
 assert.equal((await h.handlers.economy_set!({...operation(next),expectedGeneration:2,requestId:crypto.randomUUID()})).enabled,true);
});
test('forged models, reasoning, service tiers and unsupported automatic quotas fail before configuration writes',async()=>{
 const h=host(null);await plugin(h.bb);
 for(const bad of [{...config,primaryModel:'unknown'},{...config,profile:{...config.profile,model:'unknown'}},{...config,profile:{...config.profile,reasoningLevel:'invented'}},{...config,profile:{...config.profile,serviceTier:'fast'}}])await assert.rejects(h.handlers.economy_configure!(bad));
 assert.equal(h.storage.has('configuration-v1'),false);
});
test('a journal that cannot load holds with the cause, retries with backoff and recovers',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=host(),list=h.kv.list;let failures=0;h.kv.list=async()=>{failures++;throw Error('disk failed');};
 await plugin(h.bb);
 const state=h.handlers.economy_state!();assert.equal(state.available,false);assert.match(state.error,/could not load its journal: disk failed/);
 await assert.rejects(h.handlers.economy_set!(operation()),(e:any)=>e.code==='conflict');
 const dispatch=(providerId:string)=>h.hookHandlers['message.dispatch']!({thread:{id:'thr_1',providerId},attempt:'start-turn',requestedExecution:{providerId,model:'main-model',reasoningLevel:'default',serviceTier:'default'},queuedMessages:[{id:'q1'}]});
 const held=dispatch('other-provider');assert.equal(held.action,'wait');assert.match(held.reason,/could not load its journal: disk failed/);
 assert.equal(dispatch('codex').action,'proceed');
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 t.mock.timers.tick(2_000);await flush();assert.equal(failures,2);
 t.mock.timers.tick(2_000);await flush();assert.equal(failures,2,'the second retry waits 4 s');
 h.kv.list=list;t.mock.timers.tick(2_000);await flush();
 assert.equal(h.handlers.economy_state!().available,true);assert.equal(dispatch('other-provider').action,'proceed');
 for(const callback of h.cleanup)await callback();
});
test('shipped files carry no trace of the removed native integration (R14)',async()=>{
 const {readFile,readdir}=await import('node:fs/promises');
 const files=(await readdir('.',{recursive:true})).filter(f=>/^(lib|compatibility|skills)\/|^[^/]+\.(ts|tsx|md|json)$/.test(f)&&!/^(package-lock|tsconfig)\.json$/.test(f)&&/\.(ts|tsx|md|json|mjs)$/.test(f));
 assert.ok(files.includes('server.ts'));
 for(const file of files){const text=await readFile(file,'utf8');for(const needle of ['experimental_executionPolicies','bb.execution-policy/v1','native-contract'])assert.ok(!text.includes(needle),`${file} mentions ${needle}`);}
});
test('manual OFF still restores profiles when the suppression record cannot be saved',async()=>{
 for(const autoEnabled of [false,true]){
  const selected={...config,autoEnabled},h=host(selected);
  const set=h.bb.storage.kv.set;(h.bb.storage.kv as {set:typeof set}).set=async(key,value)=>{if(key.startsWith('automatic-'))throw Error('disk full');return set(key,value);};
  await plugin(h.bb);await h.handlers.economy_set!(operation(selected));
  const off=await h.handlers.economy_set!({...operation(selected),enabled:false,expectedGeneration:1,requestId:'1d1c4c11-7d0e-4a4e-9a51-2f8b8c1f3d6e'});
  assert.equal(off.enabled,false);assert.equal(generation(h),2);
  const automatic=h.handlers.economy_state!().automatic;
  if(autoEnabled)assert.equal(automatic?.status,'error');else assert.equal(automatic,undefined);
 }
});
test('package uses public SDK imports only',async()=>{const result=await experimental_scanPublicSdkOnly(process.cwd(),{allow:[/^react$/, /^react-dom(?:\/server)?$/]});assert.deepEqual(result.violations,[]);assert.deepEqual(result.privateDependencies,[]);});
test('a missing queue method is reported by the running plugin',async()=>{
 const stock=stockApis();
 const h=host(config,{...stock,threads:{...stock.threads,queuedMessages:{...stock.threads.queuedMessages,update:null}}});
 await plugin(h.bb);
 assert.equal(h.handlers.economy_state!().error,unsupportedMessage(['sdk.threads.queuedMessages.update']));
});
test('the persisted selection wins over unrelated configuration versions',async()=>{
 const h=host(null);
 h.storage.set('configuration-v1',config);
 h.storage.set('configuration-v2',{...config,primaryModel:'unknown'});
 await plugin(h.bb);
 assert.deepEqual(h.handlers.economy_configuration!().configuration,config);
});
test('each catalog request has its own cancellation signal',async()=>{
 const h=host(),signals:AbortSignal[]=[];
 const providers=h.bb.sdk.providers,original=providers.list;
 providers.list=async input=>{signals.push(input!.signal!);return original(input);};
 await plugin(h.bb);
 await h.handlers.economy_catalog!({providerId:null});
 await h.handlers.economy_catalog!({providerId:null});
 assert.ok(signals[0] instanceof AbortSignal);
 assert.notEqual(signals[0],signals[1]);
});
test('a switch queued during a configuration write rechecks the selection before mutation',async()=>{
 const h=host();await plugin(h.bb);
 let start!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{start=resolve;}),finish=new Promise<void>(resolve=>{release=resolve;});
 const save=h.kv.set;
 h.kv.set=async(key,value)=>{
  if(key==='configuration-v1'){start();await finish;}
  return save(key,value);
 };
 const changing=h.handlers.economy_configure!({...config,profile:{...config.profile,model:'another-small-model'}});
 await started;
 const switching=h.handlers.economy_set!(operation());
 release();await changing;
 await assert.rejects(switching,/model selection changed/);
 assert.equal(generation(h),0);
});
test('the server exports exactly the five existing RPC names',async()=>{
 const {rpcContract}=await import('../server');
 assert.deepEqual(Object.keys(rpcContract).sort(),['economy_catalog','economy_configuration','economy_configure','economy_set','economy_state']);
});
