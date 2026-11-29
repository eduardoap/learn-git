// API pública do motor. A UI e os testes importam daqui.
export { World, DEFAULT_START } from './world';
export type { RunResult, WorldState } from './world';
export type { GitEvent, PushRefResult, RefusalCode } from './events';
export type * from './types';
export { ancestors, getCommit, isAncestor, mergeBase, orphans, reachable, short, subject } from './graph';
export { headHash, currentBranch, resolveRev, workStatus } from './repo';
export { sha1 } from './sha1';
