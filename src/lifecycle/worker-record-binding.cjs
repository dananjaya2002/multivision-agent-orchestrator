'use strict';
// Compare persisted worker bindings only. Native adapter contract and live identity
// checks remain in resolve/forRecord/assertLive and the authorized lifecycle commands.
const {equal}=require('../project-identity-comparison.cjs');
const {sameRecordedHarness}=require('../runtimes/runtime-policy.cjs');
function sameWorker(r,receipt){return !!r&&!!receipt&&r.name===receipt.name&&r.paneId===receipt.paneId&&r.workspaceId===receipt.workspaceId&&r.initializationToken===receipt.initializationToken&&(!receipt.agentId||r.agentId===receipt.agentId)&&(!receipt.projectIdentity||equal(r.projectIdentity,receipt.projectIdentity))&&(!receipt.checkoutIdentity||equal(r.checkoutIdentity,receipt.checkoutIdentity))&&(!receipt.nativeSessionId||receipt.nativeSessionId===r.nativeSessionId)&&sameRecordedHarness(r,receipt);}
function assignmentWorkerMatches(t,role,r){const bound=t.assignmentWorkers?.[role];return !!bound&&bound.assignmentId===t.assignmentIds?.[role]&&sameWorker(r,bound);}
module.exports={sameWorker,assignmentWorkerMatches};
