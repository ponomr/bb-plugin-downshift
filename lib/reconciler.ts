import type {BbPluginApi} from '@get-bb/plugin-sdk';
import {sameProfile, type Profile} from './configuration';
import type {Journal, ThreadRecord} from './journal';

export type Bb = Pick<BbPluginApi, 'sdk' | 'events' | 'experimental_hooks' | 'pluginId'>;
type Row = Awaited<ReturnType<Bb['sdk']['threads']['queuedMessages']['list']>>[number];
export type Issue = {threadId: string; reason: string};
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  schedule(fn: () => void, ms: number): () => void;
}
export interface ReconcilerOptions {
  bb: Bb;
  journal: Journal;
  providerId: string;
  profile: Profile;
  enabled(): boolean;
  generation(): number;
  changed?(): void;
  clock?: Clock;
}

const realClock: Clock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  schedule: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
};
/** BB skips a recheck for a thread this plugin re-queued less than 1 s ago (`isPluginDispatchRequeuedRecently`). */
const pace = 1200;
const rechecks = 3;
const attempts = 6;
const backoff = (failures: number) => Math.min(60_000, 2_000 * 2 ** failures);

const errorOf = (error: unknown) => {
  const e = error as {status?: number; code?: string | null; message?: string};
  return {status: e?.status ?? 0, code: e?.code ?? null, message: String(e?.message ?? error).replace(/^HTTP \d+: /, '')};
};
class Held extends Error {
  constructor(readonly reason: string, readonly unavailable: boolean) { super(reason); }
}

/**
 * Turns held rows into matching ones and releases them (KTD3, KTD4, KTD5, KTD12).
 * Passes are serialized per thread and idempotent per row, because BB re-emits
 * `message.queued` for the same row on every re-hold.
 */
export class Reconciler {
  private readonly clock: Clock;
  private readonly chains = new Map<string, Promise<void>>();
  private readonly lastEvent = new Map<string, number>();
  private readonly reasons = new Map<string, {reason: string; unavailable: boolean}>();
  /** Scheduled retry per thread; the timer removes only this handle. */
  private readonly retries = new Map<string, () => void>();
  /** Consecutive failed passes per thread; only a successful pass resets it, so backoff grows. */
  private readonly failures = new Map<string, number>();
  private readonly rewrittenIds = new Set<string>();
  private released = false;

  constructor(private readonly o: ReconcilerOptions) { this.clock = o.clock ?? realClock; }

  start() {
    this.o.bb.events.on('message.queued', payload => this.onQueued(payload));
    this.o.bb.events.on('message.dispatched', ({entry}) => { this.rewrittenIds.delete(entry.id); });
    // A row deleted before it dispatched never fires `message.dispatched`; without this its ID would stay until release.
    this.o.bb.events.on('message.cancelled', ({entry}) => { this.rewrittenIds.delete(entry.id); });
    // A deleted thread's record would otherwise stay in KV: only held threads are ever reconciled.
    this.o.bb.events.on('thread.deleted', ({thread}) => { void this.forget(thread.id); });
  }

  rewritten(queuedMessageId: string) { return this.rewrittenIds.has(queuedMessageId); }
  reason(threadId: string) { return this.reasons.get(threadId)?.reason; }
  issues(): {pending: Issue[]; unavailable: Issue[]} {
    const pending: Issue[] = [], unavailable: Issue[] = [];
    for (const [threadId, {reason, unavailable: blocked}] of this.reasons) (blocked ? unavailable : pending).push({threadId, reason});
    return {pending, unavailable};
  }

  async sweep() {
    const rows = await this.o.bb.sdk.threads.queue.list({waitHolder: `plugin:${this.o.bb.pluginId}`});
    for (const threadId of new Set(rows.map(r => r.threadId))) void this.enqueue(threadId);
    await this.forgetMissing();
  }

  /** Drops the record of a deleted thread; there is nothing left to restore on it. */
  private async forget(threadId: string) {
    if (this.released || !this.o.journal.thread(threadId)) return;
    await this.o.journal.deleteThread(threadId).catch(() => {});
    this.o.changed?.();
  }

  /** Records of threads deleted while the plugin was not listening; only records waiting for a first turn are checked, the rest are reconciled by their own pass. */
  private async forgetMissing() {
    for (const [threadId, record] of this.o.journal.threads()) {
      if (this.released) return;
      if (record.stage !== 'awaitingFirstTurn') continue;
      const gone = await this.o.bb.sdk.threads.get({threadId}).then(() => false, error => errorOf(error).status === 404);
      if (gone) await this.forget(threadId);
    }
  }

  enqueue(threadId: string): Promise<void> {
    if (this.released) return Promise.resolve();
    const next = (this.chains.get(threadId) ?? Promise.resolve()).then(() => this.pass(threadId));
    const settled = next.catch(() => {});
    this.chains.set(threadId, settled);
    void settled.then(() => { if (this.chains.get(threadId) === settled) this.chains.delete(threadId); });
    return settled;
  }

  async idle() {
    while (this.chains.size) await Promise.all([...this.chains.values()]);
  }

  release() {
    this.released = true;
    for (const cancel of this.retries.values()) cancel();
    this.retries.clear();
    this.failures.clear();
    this.rewrittenIds.clear();
  }

  private onQueued({entry}: {entry: Row}) {
    if (this.released || entry.waitingOn?.kind !== 'plugin' || entry.waitingOn.pluginId !== this.o.bb.pluginId) return;
    this.noteEvent(entry.threadId);
    // A scheduled retry owns the thread until it fires, so a re-hold cannot start a tight failure loop.
    if (this.retries.has(entry.threadId)) return;
    void this.enqueue(entry.threadId);
  }

  private async pass(threadId: string) {
    if (this.released) return;
    try {
      await this.reconcile(threadId);
      this.settle(threadId, null);
    } catch (error) {
      if (this.released) return;
      const e = errorOf(error);
      if (e.status === 404) {
        // Row-level 404s are handled where they occur; one reaching here means the thread is gone.
        if (this.o.journal.thread(threadId)) await this.o.journal.deleteThread(threadId).catch(() => {});
        this.settle(threadId, null);
        this.o.changed?.();
        return;
      }
      const held = error instanceof Held ? error
        : e.status === 503 ? new Held("Downshift is waiting for this thread's host", true)
        : new Held(`Downshift could not apply its profile: ${e.message.slice(0, 200)}`, false);
      this.settle(threadId, held);
      await this.recheck(threadId, true);
    }
  }

  private async reconcile(threadId: string) {
    const enabled = this.o.enabled();
    let record = this.o.journal.thread(threadId);
    // OFF: pin the original back first; a row held meanwhile was composed on the Downshift pin, so it gets the full original.
    const fullRestore = !enabled && !!record && record.stage !== 'awaitingFirstTurn';
    if (fullRestore) record = await this.restore(threadId, record!);
    const rows = await this.held(threadId);
    if (!rows.length) return;
    if (!enabled && !record) return void await this.recheck(threadId);
    const thread = await this.o.bb.sdk.threads.get({threadId});
    if (thread.providerId !== this.o.providerId) return void await this.recheck(threadId);
    let want: (row: Row) => Profile;
    if (enabled) {
      await this.remember(threadId, record, rows[0]!);
      await this.pin(threadId, this.o.profile);
      want = () => this.o.profile;
    } else {
      const original = record!.original;
      // A row still on the Downshift model and reasoning was composed on the Downshift pin (a pass that
      // restored the pin may have failed before rewriting it), so it gets the full original too.
      const onPin = (row: Row) => row.model === this.o.profile.model && row.reasoningLevel === this.o.profile.reasoningLevel;
      want = row => fullRestore || onPin(row) ? original : {model: row.model ?? original.model, reasoningLevel: row.reasoningLevel ?? original.reasoningLevel, serviceTier: original.serviceTier};
    }
    await this.rewrite(threadId, want);
    await this.recheck(threadId);
  }

  /** Records the original for this ON period before any BB change (KTD5, R11). */
  private async remember(threadId: string, record: ThreadRecord | undefined, head: Row) {
    const generation = this.o.generation();
    if (record?.stage === 'pinned' && record.generation === generation) return;
    let original = record?.original;
    if (!original || record!.stage === 'awaitingFirstTurn') {
      const current = await this.o.bb.sdk.threads.defaultExecutionOptions({threadId});
      if (!original) original = current
        ? {model: current.model, reasoningLevel: current.reasoningLevel, serviceTier: current.serviceTier}
        : {model: head.model ?? this.o.profile.model, reasoningLevel: head.reasoningLevel ?? this.o.profile.reasoningLevel, serviceTier: head.serviceTier ?? 'default'};
      // R8: a hand change while OFF replaces model and reasoning; BB has no per-thread tier, so the recorded tier stays.
      else if (current) original = {...original, model: current.model, reasoningLevel: current.reasoningLevel};
    }
    await this.o.journal.putThread(threadId, {providerId: this.o.providerId, original, generation, stage: 'pinned'});
  }

  private async restore(threadId: string, record: ThreadRecord): Promise<ThreadRecord> {
    if (record.stage === 'pinned') await this.o.journal.putThread(threadId, record = {...record, stage: 'restorePending'});
    await this.pin(threadId, record.original);
    const next = {...record, stage: 'awaitingFirstTurn' as const};
    await this.o.journal.putThread(threadId, next);
    this.o.changed?.();
    return next;
  }

  private async pin(threadId: string, profile: Profile) {
    try {
      await this.o.bb.sdk.threads.update({threadId, model: profile.model, reasoningLevel: profile.reasoningLevel});
    } catch (error) {
      const e = errorOf(error);
      if (e.status === 400 && /not available in this thread's/.test(e.message)) throw new Held(`Downshift model ${profile.model} is not offered on this host`, true);
      throw error;
    }
  }

  private async held(threadId: string): Promise<Row[]> {
    const rows = await this.o.bb.sdk.threads.queuedMessages.list({threadId});
    return rows.filter(r => r.waitingOn?.kind === 'plugin' && r.waitingOn.pluginId === this.o.bb.pluginId);
  }

  /** Rewrites every held row, splitting and regrouping a group BB will not edit row by row (KTD4). */
  private async rewrite(threadId: string, want: (row: Row) => Profile) {
    let group: string[] | null = null;
    for (let attempt = 0, done = false; !done; attempt++) {
      if (attempt >= attempts) throw new Held('Downshift could not apply its profile: the queue kept changing', false);
      done = true;
      for (const row of await this.held(threadId)) {
        const target = want(row);
        if (sameProfile(row, target)) { this.rewrittenIds.add(row.id); continue; }
        try {
          await this.o.bb.sdk.threads.queuedMessages.update({threadId, queuedMessageId: row.id, expectedUpdatedAt: row.updatedAt, ...target});
          this.rewrittenIds.add(row.id);
        } catch (error) {
          const e = errorOf(error);
          if (e.status === 404) continue;
          if (e.status !== 409) throw error;
          done = false;
          if (/already being sent/.test(e.message)) return;
          if (/different execution options/.test(e.message) && !group) group = await this.split(threadId);
          break;
        }
      }
    }
    if (group) {
      try {
        await this.o.bb.sdk.threads.queuedMessages.setGroupBoundary({threadId, expectedGroupedPrefixQueuedMessageIds: group, groupBoundaryQueuedMessageId: group.at(-1)!});
      } catch { /* KTD4: the rows run as separate turns, all on the target profile. */ }
    }
  }

  private async split(threadId: string): Promise<string[] | null> {
    const queue = await this.o.bb.sdk.threads.queuedMessages.list({threadId});
    const group: string[] = [];
    for (const row of queue) { group.push(row.id); if (!row.groupWithNext) break; }
    if (group.length < 2) return null;
    try {
      await this.o.bb.sdk.threads.queuedMessages.setGroupBoundary({threadId, expectedGroupedPrefixQueuedMessageIds: [group[0]!], groupBoundaryQueuedMessageId: group[0]!});
    } catch (error) {
      // The head left or the order moved: the next attempt re-lists and splits again.
      if (errorOf(error).status === 404 || errorOf(error).status === 409) return null;
      throw error;
    }
    return group;
  }

  /** Paced rechecks while the thread is still held (KTD3). One recheck suffices to re-hold with a new reason. */
  private async recheck(threadId: string, once = false) {
    for (let i = 0; i < (once ? 1 : rechecks) && !this.released; i++) {
      const since = this.clock.now() - (this.lastEvent.get(threadId) ?? 0);
      if (since < pace) await this.clock.sleep(pace - since);
      if (this.released) return;
      await this.o.bb.experimental_hooks.recheck('message.dispatch');
      this.noteEvent(threadId);
      if (once || !(await this.held(threadId)).length) return;
    }
  }

  /** Entries older than the pace no longer delay a recheck, so they are dropped to keep the map bounded. */
  private noteEvent(threadId: string) {
    const now = this.clock.now();
    for (const [id, at] of this.lastEvent) if (now - at >= pace) this.lastEvent.delete(id);
    this.lastEvent.set(threadId, now);
  }

  private settle(threadId: string, held: Held | null) {
    const before = this.reasons.get(threadId)?.reason;
    this.retries.get(threadId)?.();
    this.retries.delete(threadId);
    if (!held) {
      this.failures.delete(threadId);
      this.reasons.delete(threadId);
    } else {
      this.reasons.set(threadId, {reason: held.reason, unavailable: held.unavailable});
      const failures = this.failures.get(threadId) ?? 0;
      this.failures.set(threadId, failures + 1);
      this.retries.set(threadId, this.clock.schedule(() => { this.retries.delete(threadId); void this.enqueue(threadId); }, backoff(failures)));
    }
    if (before !== this.reasons.get(threadId)?.reason) this.o.changed?.();
  }
}
