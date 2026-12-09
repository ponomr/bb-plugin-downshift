import type {BbPluginApi} from '@get-bb/plugin-sdk';

/** Stock BB 0.51.0 APIs Downshift needs. Plugin hooks and SDK routes, not a companion build. */
const required = [
  'experimental_hooks.on', 'experimental_hooks.recheck', 'events.on',
  'sdk.threads.update', 'sdk.threads.defaultExecutionOptions', 'sdk.threads.queue.list',
  'sdk.threads.queuedMessages.list', 'sdk.threads.queuedMessages.update', 'sdk.threads.queuedMessages.setGroupBoundary',
] as const;

const lookup = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => value && (typeof value === 'object' || typeof value === 'function') ? (value as Record<string, unknown>)[key] : undefined, root);

/** Names of the required APIs this host lacks; empty means supported. */
export function missingStockApis(bb: BbPluginApi): string[] {
  return required.filter(path => {
    try { return typeof lookup(bb, path) !== 'function'; } catch { return true; }
  });
}

export const unsupportedMessage = (missing: readonly string[]) =>
  `Downshift requires BB 0.51.0 or newer. This BB lacks ${missing.join(', ')}.`;
