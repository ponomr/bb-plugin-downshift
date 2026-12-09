import type {BbPluginApi} from '@get-bb/plugin-sdk';
import type {Configuration} from './configuration';
import type {DispatchSnapshot} from './dispatch-decision';
import type {Journal} from './journal';
import {configurationId} from './policy-id';
import {Reconciler, type Clock} from './reconciler';
import type {DownshiftState} from './state';

type Bb = Pick<BbPluginApi, 'sdk' | 'events' | 'experimental_hooks' | 'pluginId'>;
export type SwitchOperation = {enabled: boolean; expectedGeneration: number; requestId: string};

/** Hook view while the journal is still loading: turns of the configured provider wait (KTD6). */
export const startingSnapshot = (config: Configuration): DispatchSnapshot => ({
  providerId: config.providerId, profile: config.profile, loaded: false, enabled: false,
  record: () => undefined, rewritten: () => false, reason: () => undefined, drop: () => {},
});

/**
 * Plugin-side controller on stock BB with the shape the native one had (KTD1):
 * the switch lives in the journal, the reconciler enforces it turn by turn.
 */
export class StockController {
  private readonly reconciler: Reconciler;
  private readonly listeners = new Set<() => void>();
  private released = false;

  constructor(private readonly o: {bb: Bb; journal: Journal; configuration: Configuration; clock?: Clock}) {
    const {journal, configuration} = o;
    this.reconciler = new Reconciler({
      bb: o.bb, journal, providerId: configuration.providerId, profile: configuration.profile,
      enabled: () => journal.switch.enabled, generation: () => journal.switch.generation,
      changed: () => this.notify(), clock: o.clock,
    });
  }

  /** Subscribes to held rows and resumes work a reload interrupted (R11). */
  start() {
    this.reconciler.start();
    this.reconciler.sweep().catch(() => {});
    if (!this.o.journal.switch.enabled) this.restoreAll();
  }

  status(): DownshiftState {
    const {journal, configuration} = this.o, sw = journal.switch, records = journal.threads();
    const mine = records.filter(([, r]) => r.providerId === configuration.providerId).map(([, r]) => r);
    const restoring = !sw.enabled && records.some(([, r]) => r.stage !== 'awaitingFirstTurn');
    return {
      configurationId: configurationId(configuration), available: true, error: null,
      phase: sw.enabled ? 'on' : restoring ? 'disabling' : 'off',
      generation: sw.generation, enabled: sw.enabled, profile: configuration.profile,
      eligible: mine.length,
      ready: mine.filter(r => sw.enabled ? r.stage === 'pinned' && r.generation === sw.generation : r.stage === 'awaitingFirstTurn').length,
      ...this.reconciler.issues(), conflicts: [],
    };
  }

  /** Persists the switch before acting (KTD1); OFF then restores in the background (KTD7). */
  async set(input: SwitchOperation): Promise<DownshiftState> {
    if (this.released) throw Error('Downshift was unloaded.');
    const {journal, configuration} = this.o;
    const repeated = journal.switch.results.some(r => r.requestId === input.requestId);
    await journal.setSwitch({...input, configurationId: configurationId(configuration)});
    if (!repeated && !input.enabled) this.restoreAll();
    this.notify();
    return this.status();
  }

  /** Resolves when no reconciler pass is running; for tests and orderly shutdown. */
  idle() { return this.reconciler.idle(); }

  subscribe(changed: () => void) {
    this.listeners.add(changed);
    return () => { this.listeners.delete(changed); };
  }

  /** Stops timers and subscriptions; the journal stays so a later start resumes from it. */
  release() {
    this.released = true;
    this.reconciler.release();
    this.listeners.clear();
  }

  /** In-memory view for the dispatch hook (KTD2). */
  snapshot(): DispatchSnapshot {
    const {journal, configuration} = this.o, r = this.reconciler;
    return {
      providerId: configuration.providerId, profile: configuration.profile, loaded: true, enabled: journal.switch.enabled,
      record: threadId => journal.thread(threadId),
      rewritten: id => r.rewritten(id),
      reason: threadId => r.reason(threadId),
      drop: threadId => {
        if (journal.thread(threadId)?.stage !== 'awaitingFirstTurn') return;
        journal.deleteThread(threadId).then(() => this.notify(), () => {});
      },
    };
  }

  private restoreAll() {
    for (const [threadId, record] of this.o.journal.threads()) if (record.stage !== 'awaitingFirstTurn') void this.reconciler.enqueue(threadId);
  }

  private notify() {
    if (this.released) return;
    for (const listener of this.listeners) listener();
  }
}
