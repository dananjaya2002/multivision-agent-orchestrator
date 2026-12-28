'use strict';
const OWNER_MCP_NAMES=Object.freeze(['multivision','herdr-session']);
const SUBMIT_TOOL='multivision';
const isOwnerMcpServer=name=>OWNER_MCP_NAMES.includes(name);
const canonicalTool=name=>name==='herdr_orchestrate'?SUBMIT_TOOL:name;
module.exports={OWNER_MCP_NAMES,SUBMIT_TOOL,isOwnerMcpServer,canonicalTool};
