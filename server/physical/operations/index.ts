// Every phone operation this build knows, in one list.
//
// Add an operation by adding it to the app's file and to this list; there is nothing else to register, and no file to
// import. The order is what the list reports, so the operations a person reaches for first go first.
import { douyinOperations } from "./douyin.ts";
import { APPS, type AppId, type Operation } from "./types.ts";
import { wechatOperations } from "./wechat.ts";
import { xiaohongshuOperations } from "./xiaohongshu.ts";

export const OPERATIONS: readonly Operation[] = [
  ...wechatOperations,
  ...douyinOperations,
  ...xiaohongshuOperations,
];

const byId = new Map(OPERATIONS.map((operation) => [operation.id, operation]));

/** The operation an id names, or `undefined` — callers decide whether that is a typo or an app this build lacks. */
export function findOperation(id: string): Operation | undefined {
  return byId.get(id.trim());
}

/** The Android package an operation drives, from the app it belongs to. */
export function packageOf(operation: Operation): string {
  return APPS[operation.app].package;
}

export function appIdOf(operation: Operation): AppId {
  return operation.app;
}

export type { Operation };
