import {defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi} from '@get-bb/plugin-sdk';
import {z} from 'zod';
import {AutomaticDownshift, type AutomaticRecord, type QuotaSnapshot, type ModeOperation} from './lib/automatic';
import {registerDispatchHook} from './lib/dispatch-decision';
import {Journal, SwitchConflictError} from './lib/journal';
import {StockController,startingSnapshot} from './lib/stock-controller';
import {readNativeQuota} from './lib/quota-source';
import {missingStockApis,unsupportedMessage} from './lib/stock-capability';
import {downshiftStateSchema, downshiftSetSchema, unavailableDownshift, type DownshiftState} from './lib/state';
import {catalogSchema,configurationSchema,checkSelection,type Catalog,type Configuration} from './lib/configuration';
import {configurationId} from './lib/policy-id';

const readTimeoutMs=12_000;
const configurationKey='configuration-v1';
const manualCheckpointId='journal-v1';
const setupSchema=z.object({executionSupported:z.boolean(),configuration:configurationSchema.nullable()});
export const rpcContract=defineRpcContract({
 economy_state:{input:z.null(),output:downshiftStateSchema},
 economy_set:{input:downshiftSetSchema,output:downshiftStateSchema},
 economy_configuration:{input:z.null(),output:setupSchema},
 economy_catalog:{input:z.object({providerId:z.string().max(64).nullable()}),output:catalogSchema},
 economy_configure:{input:configurationSchema,output:setupSchema},
});

export default async function plugin(bb:BbPluginApi){
 // Read by the app; BB renders the toggle on the plugin's settings page.
 bb.settings.define({showHeaderSwitch:{type:'boolean',label:'Show the switch in the page header',description:'Off hides the header switch only. Downshift keeps working, and the app-wide tint still shows while it is on.',default:true}});
 const absent=missingStockApis(bb),unsupported=absent.length?unsupportedMessage(absent):null;
 let configuration:Configuration|null=null,journal:Journal|null=null;
 let controller:StockController|null=null,unsubscribe=()=>{},automatic:AutomaticDownshift|null=null;
 let configurationError=unsupported??'Choose your main model and a Downshift model in Downshift settings.';
 let latestQuota:QuotaSnapshot|null=null,quotaSignal:AbortSignal|null=null,disposed=false,reconfiguring=false,epoch=0,manualOffPending=0;
 let journalError:string|null=null;
 // One handler for the plugin's lifetime; it reads whichever controller is current (KTD2).
 if(!unsupported)registerDispatchHook(bb,()=>disposed?null:controller?.snapshot()??(configuration&&!journal?startingSnapshot(configuration,journalError):null));
 const parsed=configurationSchema.safeParse(await bb.storage.kv.get<unknown>(configurationKey));
 configuration=parsed.success?parsed.data:null;
 const loadJournal=async()=>{
  try{journal=await Journal.load(bb.storage.kv);journalError=null;return true;}
  catch(error){journalError=configurationError=`Downshift could not load its journal: ${error instanceof Error?error.message.slice(0,500):'unknown error'}`;return false;}
 };
 if(!unsupported)await loadJournal();
 let supported=!!journal;
 let readingAbort=new AbortController();
 let operations:Promise<unknown>=Promise.resolve();
 const serialize=<T,>(action:()=>Promise<T>):Promise<T>=>{const result=operations.then(action);operations=result.catch(()=>{});return result;};
 const publish=()=>{if(!disposed)bb.realtime.publish('economy-changed',null);};
 const status=():DownshiftState=>{
  if(!controller)return unavailableDownshift(configurationError);
  try{return {...downshiftStateSchema.parse(controller.status()),configurationId:configuration?configurationId(configuration):null};}
  catch{return unavailableDownshift('The Downshift controller returned an invalid state. No switch is allowed.');}
 };
 const set=async(input:ModeOperation):Promise<DownshiftState>=>{
  if(!controller||disposed)throw new experimental_PluginRpcRefusal({code:'conflict',message:configurationError});
  try{await controller.set(input);return status();}
  catch(error){if(error instanceof SwitchConflictError)throw new experimental_PluginRpcRefusal({code:'conflict',message:error.message});throw error;}
 };
 const release=()=>{epoch++;readingAbort.abort();readingAbort=new AbortController();automatic?.dispose();automatic=null;unsubscribe();unsubscribe=()=>{};controller?.release();controller=null;latestQuota=null;};
 const quotaReadSignal=(signal:AbortSignal)=>AbortSignal.any([signal,readingAbort.signal,AbortSignal.timeout(readTimeoutMs)]);
 const register=()=>{
  if(!journal||!configuration||disposed)return;
  const config=configuration;
  const automaticKey=`automatic-v2:${config.providerId}`;
  try{
   const handle=new StockController({bb,journal,configuration:config});controller=handle;
   unsubscribe=handle.subscribe(publish);handle.start();
   automatic=new AutomaticDownshift({
    load:async()=>(await bb.storage.kv.get<AutomaticRecord>(automaticKey))??(await bb.storage.kv.get<unknown>(`automatic-v1:${config.providerId}`))??null,
    save:value=>bb.storage.kv.set(automaticKey,value),
    // The journal's switch generation is global across selections, so the checkpoint has one fixed key.
    manualCheckpoint:{policyId:manualCheckpointId,load:()=>bb.storage.kv.get<unknown>(`automatic-manual-v1:${manualCheckpointId}`),save:value=>bb.storage.kv.set(`automatic-manual-v1:${manualCheckpointId}`,value)},
    mode:status,set:input=>{if(disposed||reconfiguring||manualOffPending>0||!quotaSignal||quotaSignal.aborted||configuration!==config)throw Error('Configuration changed');return set(input);},
    providerId:config.providerId,primaryModel:config.primaryModel,policyId:configurationId(config),
    confirm:async()=>{if(!quotaSignal||disposed||reconfiguring||configuration!==config)return null;const read=await readNativeQuota(bb.sdk,config,quotaReadSignal(quotaSignal));return read.quota;},
   });
  }catch(error){configurationError=`Downshift could not start: ${error instanceof Error?error.message.slice(0,500):'unknown error'}`;release();}
 };
 register();
 if(unsupported)bb.status.needsConfiguration(unsupported);
 // A failed load keeps turns held with its reason (hold, never fall back) and retries until it loads.
 // BB clears needs-configuration only on reload, so the error shows in the state and hold reason instead.
 if(!unsupported&&!journal)void(async()=>{
  for(let delay=2_000;!disposed;delay=Math.min(60_000,delay*2)){
   await new Promise(resolve=>setTimeout(resolve,delay));
   if(disposed||!await loadJournal()||disposed)continue;
   supported=true;configurationError='Choose your main model and a Downshift model in Downshift settings.';
   // The controller's start sweep reconciles and releases the turns held meanwhile.
   register();publish();return;
  }
 })();
 bb.onDispose(async()=>{disposed=true;const previous=automatic;release();await previous?.settled();});
 const catalog=async(providerId:string|null):Promise<Catalog>=>{
  const signal=AbortSignal.timeout(readTimeoutMs);
  const providers=(await bb.sdk.providers.list({signal})).filter(p=>p.available).map(p=>({id:p.id,label:p.displayName,usageSupported:p.maintenance.usage}));
  if(!providerId)return {providers,models:[],error:null};
  if(!providers.some(p=>p.id===providerId))return {providers,models:[],error:'This provider is unavailable.'};
  const result=await bb.sdk.providers.models({providerId,preferCached:false,signal});
  if(result.modelLoadError)return {providers,models:[],error:'BB could not confirm this model catalog. Check the provider connection and try again.'};
  const models=result.models.filter(m=>(!m.routeProviderId||m.routeProviderId===providerId)&&m.reasoningDiscovery!=='unknown').map(m=>({
   model:m.model,label:m.displayName,
   reasoningLevels:m.supportedReasoningEfforts.length?m.supportedReasoningEfforts.map(r=>({id:r.reasoningEffort,label:r.label??r.reasoningEffort})):[{id:m.defaultReasoningEffort,label:'Default'}],
   defaultReasoningLevel:m.defaultReasoningEffort,
   serviceTiers:[{id:'default',label:'Default'},...(m.supportedServiceTiers??[]).filter(t=>t.id!=='default').map(t=>({id:t.id,label:t.label??t.id}))],
  }));
  return {providers,models,error:models.length?null:'No confirmed models are available on the primary machine.'};
 };
 bb.rpc.register(rpcContract,{
  economy_state:()=>({...status(),...(configuration?.autoEnabled&&automatic?{automatic:automatic.view}:{})}),
  economy_configuration:()=>({executionSupported:supported,configuration}),
  economy_catalog:input=>catalog(input.providerId),
  economy_configure:async input=>{
   // A selection is plain data: persist it even when switching is unavailable so it survives reloads and applies once it is.
   if(disposed)throw new experimental_PluginRpcRefusal({code:'conflict',message:'Downshift was unloaded.'});
   input=configurationSchema.parse(input);
   checkSelection(input,await catalog(input.providerId));
   return serialize(async()=>{
    if(disposed)throw Error('Downshift was unloaded.');
    if(controller&&JSON.stringify(input)===JSON.stringify(configuration))return {executionSupported:true,configuration};
    if(controller&&status().phase!=='off')throw new experimental_PluginRpcRefusal({code:'conflict',message:'Turn Downshift off and wait for restoration before changing models.'});
    reconfiguring=true;readingAbort.abort();readingAbort=new AbortController();
    try{
     await bb.storage.kv.set(configurationKey,input);
     automatic?.dispose();await automatic?.settled();
     release();configuration=input;register();publish();
     if(supported&&!controller)throw new experimental_PluginRpcRefusal({code:'conflict',message:`Model selection saved, but Downshift could not activate it. ${configurationError}`});
     return {executionSupported:supported,configuration};
    }finally{reconfiguring=false;}
   });
  },
  economy_set:async input=>{
   // Suppression must finish before entering the mutation queue used by auto ON.
   // A manual OFF therefore remains the final operation even if an auto request was already prepared.
   if(!configuration||input.configurationId!==configurationId(configuration))throw new experimental_PluginRpcRefusal({code:'conflict',message:'The model selection changed. Refresh Downshift before switching.'});
   const current=automatic;if(!input.enabled)manualOffPending++;
   try{
   let suppressionSaved=true;
   if(!input.enabled&&current)try{await current.suppress(latestQuota);}catch{suppressionSaved=false;if(automatic===current)current.pauseForManualRecovery();}
   return await serialize(async()=>{
    if(!configuration||input.configurationId!==configurationId(configuration))throw new experimental_PluginRpcRefusal({code:'conflict',message:'The model selection changed. Refresh Downshift before switching.'});
    const {configurationId:_selectionId,...operation}=input;const next=await set(operation);
    if(!input.enabled&&!suppressionSaved&&current&&automatic===current&&!await current.hasDurableOffPause(next)){
     publish();throw new experimental_PluginRpcRefusal({code:'conflict',message:'Downshift is off, but its automatic pause could not be saved or confirmed. Auto is paused for this load. Retry manual OFF after storage recovers before reloading.'});
    }
    if(current&&automatic===current&&(input.enabled||suppressionSaved))try{await current.acknowledgeManualMode(next);}catch{current.pauseForManualRecovery();}
    publish();return {...next,...(configuration.autoEnabled&&automatic?{automatic:automatic.view}:{})};
   });
   }finally{if(!input.enabled)manualOffPending--;}
  },
 });
 bb.background.service('quota',{
  async start(signal){
   quotaSignal=signal;
   while(!signal.aborted&&!disposed){
    const config=configuration,observer=automatic,version=epoch;
    // A paused observer keeps its warning; quota polling must not replace it.
    if(config?.autoEnabled&&observer&&!observer.requiresManualRecovery){
     const {quota,issue}=await readNativeQuota(bb.sdk,config,quotaReadSignal(signal));
     if(signal.aborted||disposed)return;
     if(version===epoch&&configuration===config&&!reconfiguring){latestQuota=quota;await observer.observe(quota);if(!quota&&issue&&!observer.requiresManualRecovery)observer.view={status:'stale',message:issue};publish();}
    }
    await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,30_000);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
   }
  },
 });
}
