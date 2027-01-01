'use strict';
const {config, roleInstructionParts, ownerGuidanceText} = require('../src/common.cjs');
const profiles = require('../src/config/capability-policy.cjs');

function describeRoles() {
  const {agents, useModelOverrides} = config();
  const mcpNames = [...new Set(agents.flatMap(agent => Object.keys(agent.mcpServers || {})))].sort();
  return {
    useModelOverrides,
    mcpNames,
    agents: agents.map(agent => {
      const {coreInstructions,guidance}=roleInstructionParts(agent.role);
      return {
        role: agent.role, displayName:agent.displayName, directoryOnly:agent.directoryOnly===true, soloEnabled:agent.soloEnabled===true, harness: agent.harness || 'codex', model: agent.model,
        capability: profiles.capabilitiesFor(agent)[0], capabilities:profiles.capabilitiesFor(agent), selectableCapabilities:profiles.selectableCapabilities(agent), permissionProfile: profiles.resolve(agent), effort: agent.effort, coreInstructions, guidance, instructions: guidance?coreInstructions+'\n\n'+ownerGuidanceText(guidance):coreInstructions,
        appsEnabled:agent.appsEnabled!==false,mcpServers: agent.mcpServers || {}, mcpSelectionOnly: agent.mcpSelectionOnly === true,...(Object.hasOwn(agent,'mcpToolSelection')?{mcpToolSelection:require('../src/config/mcp-tool-policy.cjs').publicSelection(agent)}:{})
      };
    })
  };
}

module.exports = {describeRoles};
