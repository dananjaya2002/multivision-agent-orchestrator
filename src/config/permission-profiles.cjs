'use strict';

// Static capability decisions are independent of the task-native authority checks.
const {CAPABILITIES,resolve,capabilitiesFor,selectableCapabilities,supportsLegacyLane,supportsRuntimeCapability,supportsDirectoryRuntime,supportsOpenCodeDirectoryEdit,identity,plan,brokerDecision}=require('./capability-policy.cjs');

const {launchSandbox,assertRecordedSandbox}=require('./native-sandbox-policy.cjs').createNativeSandboxPolicy({
 scope:()=>require('../tasks/task-scope.cjs'),roleForName:role=>require('../common.cjs').roleForName(role)
});

module.exports={CAPABILITIES,resolve,capabilitiesFor,selectableCapabilities,supportsLegacyLane,supportsRuntimeCapability,supportsDirectoryRuntime,supportsOpenCodeDirectoryEdit,identity,plan,brokerDecision,launchSandbox,assertRecordedSandbox};
