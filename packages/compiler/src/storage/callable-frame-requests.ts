import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import { callablePaths } from "../semantic/callable-paths.js";
import type { StorageRequest } from "./storage-types.js";

/** Source binding whose frame request contains callable bytes. */
export type CallableFrameRequest = StorageRequest & {
  /** Source value stored in the frame. */
  readonly binding: NonNullable<StorageRequest["binding"]>;
  /** The stored value's declared type. */
  readonly type: SemanticType;
};

/** Check declarations whose home holds their callable bytes rather than a borrow. */
export function isCallableFrameRequest(request: StorageRequest): request is CallableFrameRequest {
  if (request.storageClass !== "local" && request.storageClass !== "parameter") return false;
  if (request.binding === null || request.type === null) return false;
  // A borrowed aggregate's home holds the caller object's address, never its bytes.
  if (
    request.storageClass === "parameter" &&
    (request.type.kind === "struct" || request.type.kind === "array")
  )
    return false;
  return callablePaths(request.type).length > 0;
}

/** Whether final placement can give a callable binding different source execution homes. */
export function hasRepeatedCallableFrameRequest(requests: readonly StorageRequest[]): boolean {
  const seen = new Set<string>();
  for (const request of requests) {
    if (request.binding === null) continue;
    const key = bindingIdentityKey(request.binding);
    if (seen.has(key) && isCallableFrameRequest(request)) return true;
    seen.add(key);
  }
  return false;
}
