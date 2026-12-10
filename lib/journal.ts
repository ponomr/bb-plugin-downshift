import type {BbPluginApi} from '@get-bb/plugin-sdk';
import {z} from 'zod';
import {profileSchema} from './configuration';

type Kv = BbPluginApi['storage']['kv'];

/** KV keys. The `journal-v1:` prefix keeps them apart from `configuration-v1` and `automatic-v*`. */
const prefix = 'journal-v1:';
export const switchKey = `${prefix}switch`;
export const threadKey = (threadId: string) => `${prefix}thread:${threadId}`;
const keepResults = 16;

const resultSchema = z.object({requestId: z.string(), enabled: z.boolean(), generation: z.number().int().nonnegative()});
const switchSchema = z.object({
  enabled: z.boolean(),
  generation: z.number().int().nonnegative(),
  configurationId: z.string().nullable(),
  results: z.array(resultSchema),
});
const threadSchema = z.object({
  providerId: z.string(),
  original: profileSchema,
  /** Generation of the ON period that recorded the original. */
  generation: z.number().int().nonnegative(),
  stage: z.enum(['pinned', 'restorePending', 'awaitingFirstTurn']),
});
export type SwitchRecord = z.infer<typeof switchSchema>;
export type SwitchResult = z.infer<typeof resultSchema>;
export type ThreadRecord = z.infer<typeof threadSchema>;
export type SwitchOperation = {enabled: boolean; expectedGeneration: number; requestId: string};
export type SwitchInput = SwitchOperation & {configurationId: string};

export class SwitchConflictError extends Error {
  readonly code = 'execution_policy_conflict';
}

/**
 * Durable switch and per-thread original profiles (KTD6).
 * Unparsable entries load as absent so corrupt data never blocks a send.
 * Memory changes only after the KV write resolves; writes run one at a time.
 */
export class Journal {
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(private readonly kv: Kv, private current: SwitchRecord, private readonly records: Map<string, ThreadRecord>) {}

  static async load(kv: Kv): Promise<Journal> {
    const parsed = switchSchema.safeParse(await kv.get<unknown>(switchKey));
    const records = new Map<string, ThreadRecord>();
    const threadPrefix = threadKey('');
    const keys = await kv.list(threadPrefix);
    const values = await Promise.all(keys.map(key => kv.get<unknown>(key)));
    keys.forEach((key, i) => {
      const record = threadSchema.safeParse(values[i]);
      if (record.success) records.set(key.slice(threadPrefix.length), record.data);
    });
    return new Journal(kv, parsed.success ? parsed.data : {enabled: false, generation: 0, configurationId: null, results: []}, records);
  }

  get switch(): SwitchRecord { return this.current; }
  thread(threadId: string): ThreadRecord | undefined { return this.records.get(threadId); }
  threads(): [string, ThreadRecord][] { return [...this.records]; }

  /** `repeated` is true when `requestId` was already applied: the stored result comes back and nothing changes. */
  setSwitch(input: SwitchInput): Promise<{result: SwitchResult; repeated: boolean}> {
    return this.serialize(async () => {
      const seen = this.current.results.find(r => r.requestId === input.requestId);
      if (seen) return {result: seen, repeated: true};
      if (input.expectedGeneration !== this.current.generation) {
        throw new SwitchConflictError('Downshift changed in another window. Refresh and try again.');
      }
      const result = {requestId: input.requestId, enabled: input.enabled, generation: this.current.generation + 1};
      const next = {enabled: input.enabled, generation: result.generation, configurationId: input.configurationId, results: [...this.current.results, result].slice(-keepResults)};
      await this.kv.set(switchKey, next);
      this.current = next;
      return {result, repeated: false};
    });
  }

  putThread(threadId: string, record: ThreadRecord): Promise<void> {
    const value = threadSchema.parse(record);
    return this.serialize(async () => { await this.kv.set(threadKey(threadId), value); this.records.set(threadId, value); });
  }

  deleteThread(threadId: string): Promise<void> {
    return this.serialize(async () => { await this.kv.delete(threadKey(threadId)); this.records.delete(threadId); });
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.then(action);
    this.chain = result.catch(() => {});
    return result;
  }
}
