/**
 * @dotmix/sync — The mutation id of a register nothing has written yet
 *
 * Internal (not re-exported from the package index). Lower than every real id under
 * compareMutationIds, so any real write wins over it.
 */

import type { MutationId } from "../types.js";

/** The id of a register nothing has written yet; lower than every real id. */
export const UNWRITTEN_MUTATION_ID: MutationId = Object.freeze({ timestamp: -1, clientId: "", sequence: -1 });
