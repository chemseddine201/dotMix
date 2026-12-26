/**
 * @dotmix/sync — Registration of a replicated collection with a legacy SyncEngine
 *
 * A SyncEngine passed as `syncEngine` routes legacy mutations to registered stores. On the
 * replicated engine a remote change is accepted only as a signed operation envelope, so plain
 * legacy mutations are refused by processRemoteMutation. Zero external dependencies.
 */

import type { Mutation } from "../types.js";
import type { SyncEngine as SyncEngineType } from "../engine/engine.js";
import type { ReplicationEngine } from "../protocol/engine.js";
import { processRemoteMutation } from "./remote-handler.js";

export interface SyncEngineBindingHooks {
  readonly getEngine: () => ReplicationEngine;
  readonly onTopologyError: (code: string) => void;
  readonly onAccepted: () => void;
  readonly rollback: (mutationIdStr: string) => void;
  readonly commit: (mutationIdStr: string) => void;
  readonly compact: () => number;
}

export function bindToSyncEngine(
  syncEngine: unknown,
  collectionIdentifier: string,
  hooks: SyncEngineBindingHooks
): { boundSyncEngine?: SyncEngineType | undefined; unregister?: (() => void) | undefined } {
  if (!syncEngine || typeof (syncEngine as { registerStore?: unknown }).registerStore !== "function") return {};
  const unregister = (syncEngine as {
    registerStore: (storeKey: string, handler: unknown) => () => void;
  }).registerStore(collectionIdentifier, {
    applyRemoteMutation: (remoteMutation: Mutation<unknown>): void => {
      void processRemoteMutation(remoteMutation, hooks.getEngine()).then((outcome) => {
        if (outcome.topologyError) hooks.onTopologyError(outcome.topologyError);
        else if (outcome.accepted) hooks.onAccepted();
      });
    },
    rollbackMutation: (mutationIdStr: string): void => hooks.rollback(mutationIdStr),
    commitMutation: (mutationIdStr: string): void => hooks.commit(mutationIdStr),
    compact: (_ackWatermarkClock: number): number => hooks.compact(),
  });
  return { boundSyncEngine: syncEngine as SyncEngineType, unregister };
}
