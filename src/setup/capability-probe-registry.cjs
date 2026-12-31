'use strict';
// Static approved diagnostic selector. No runtime launch or discovery here.
// A new adapter descriptor alone cannot make any diagnostic runnable.
const {isBuiltIn}=require('../runtimes/runtime-contract.cjs');
const CAPABILITIES=Object.freeze(['read','edit','test','delegate']);
const selectors=Object.freeze({codex:()=>require('./codex-capability-probe.cjs'),opencode:()=>require('./opencode-capability-probe.cjs')});
function pathsFor(capability){return !CAPABILITIES.includes(capability)?[]:capability==='delegate'?['direct','managed-coordinator']:['direct','managed-worker'];}
function resolve(spec){
 if(!spec||!pathsFor(spec.capability).includes(spec.executionPath)||!isBuiltIn(spec.runtime)||!Object.hasOwn(selectors,spec.runtime))return null;
 return selectors[spec.runtime]();
}
function select(spec){
 const selected=resolve(spec)?.select(spec);
 return typeof selected?.run==='function'?selected:null;
}
function unavailableReason(spec){return resolve(spec)?.unavailableReason(spec)??null;}
module.exports={CAPABILITIES,pathsFor,select,unavailableReason};
