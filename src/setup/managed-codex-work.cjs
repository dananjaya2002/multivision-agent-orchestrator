'use strict';

// Managed compatibility does not change the native runtime's sandbox or trust.
// A direct model result is never proof for these managed workflows.
const VERSION='managed-codex-work-unavailable-v1';
const blocked=Object.freeze({
 edit:'Managed Codex Edit is not verified under the native runtime’s current permissions. MultiVision does not change Codex sandbox or folder trust settings.',
 test:'Managed Codex Run checks is not verified: there is no approved fixed-command path with a native execution receipt.'
});
function supports(_operation,_model){return false;}
function unavailableReason(operation,_model){
 return typeof operation==='string'&&Object.hasOwn(blocked,operation)
  ? blocked[operation] : 'That managed Codex work check is unavailable.';
}
function runDashboardProbe({operation,model}={}){
 return Promise.resolve({result:'failed',reason:unavailableReason(operation,model)});
}
module.exports={VERSION,supports,unavailableReason,runDashboardProbe};
