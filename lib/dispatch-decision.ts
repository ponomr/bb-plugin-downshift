import type {BbPluginApi, MessageDispatchHookContext} from '@get-bb/plugin-sdk';
import {sameProfile, type Profile} from './configuration';
import type {ThreadRecord} from './journal';

type Decision = {action: 'proceed'} | {action: 'wait'; reason: string; recheckAt?: number};

/** In-memory view the hook reads. It never awaits or touches the host, catalog or KV (R18). */
export interface DispatchSnapshot {
  providerId: string;
  profile: Profile;
  /** False until the journal has loaded; `reason` then explains a failed load. */
  loaded: boolean;
  enabled: boolean;
  record(threadId: string): ThreadRecord | undefined;
  /** Queued-message IDs the reconciler rewrote to the profile. */
  rewritten(queuedMessageId: string): boolean;
  /** Latest hold reason the reconciler stored for the thread. */
  reason(threadId: string): string | undefined;
  /** Forget an `awaitingFirstTurn` record after its first turn proceeds (F3). */
  drop(threadId: string): void;
}

const recheckMs = 30_000;
const proceed: Decision = {action: 'proceed'};
const wait = (reason: string): Decision => ({action: 'wait', reason});

/** The decision table of the plan's High-Level Technical Design, top to bottom. */
export function decide(ctx: MessageDispatchHookContext, s: DispatchSnapshot | null): {decision: Decision; drop?: string} {
  const threadId = ctx.thread.id, requested = ctx.requestedExecution;
  if (!s || ctx.thread.providerId !== s.providerId) return {decision: proceed};
  if (ctx.attempt === 'join-turn') return {decision: proceed};
  if (!s.loaded) return {decision: wait(s.reason(threadId) ?? 'Downshift is starting')};
  if (s.enabled) {
    if (sameProfile(requested, s.profile)) return {decision: proceed};
    const rewritten = ctx.queuedMessages.length > 0 && ctx.queuedMessages.every(m => s.rewritten(m.id));
    if (rewritten && requested.model === s.profile.model && requested.reasoningLevel === s.profile.reasoningLevel) return {decision: proceed};
    return {decision: wait(s.reason(threadId) ?? `Downshift is switching this thread to ${s.profile.model}`)};
  }
  const record = s.record(threadId);
  if (!record) return {decision: proceed};
  // A turn still on the Downshift model and reasoning was composed on the Downshift pin, so it waits for the rewrite.
  const onPin = requested.model === s.profile.model && requested.reasoningLevel === s.profile.reasoningLevel
    && (requested.model !== record.original.model || requested.reasoningLevel !== record.original.reasoningLevel);
  if (record.stage === 'awaitingFirstTurn' && !onPin && requested.serviceTier === record.original.serviceTier) return {decision: proceed, drop: threadId};
  if (record.stage !== 'awaitingFirstTurn' && sameProfile(requested, record.original)) return {decision: proceed};
  return {decision: wait(s.reason(threadId) ?? "Downshift is restoring this thread's original model")};
}

/** Registers the one `message.dispatch` handler; it reads whichever snapshot is current (KTD2). */
export function registerDispatchHook(bb: Pick<BbPluginApi, 'experimental_hooks'>, current: () => DispatchSnapshot | null) {
  bb.experimental_hooks.on('message.dispatch', ctx => {
    let decision: Decision;
    try {
      const s = current(), result = decide(ctx, s);
      decision = result.decision;
      if (result.drop) s?.drop(result.drop);
    } catch (error) {
      // A throw would fail the attempt and drop out of Downshift's control; holding keeps the message (R6).
      decision = wait(`Downshift could not decide: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
    }
    return decision.action === 'wait' ? {...decision, recheckAt: Date.now() + recheckMs} : decision;
  });
}
