'use strict';
const crypto=require('node:crypto');
// Preserve persisted session tags and the original session-ID validation contract.
function sessionTag(sessionId) { return crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 10); }
function assertSessionId(id) { if (typeof id !== 'string' || !/^[A-Za-z0-9_:.\-]{8,128}$/.test(id)) throw new Error('session_id must be the session ID from the Codex SessionStart hook'); }
// Name projection only; live ownership is verified by the caller.
function agentName(s,role){const suffix={ceo:'c',engineer:'e',qa:'q',security:'s',devops:'d',cto:'t'}[role]||crypto.createHash('sha256').update(role).digest('hex').slice(0,12);return `hso${s.tag}${suffix}`;}
// Local-client namespace classification only; enrollment and token verification stay in client-auth.
const CLIENT_PREFIX='hso_client_',CLIENT_ID=/^hso_client_[a-f0-9]{32}$/;
const reservedClientId=id=>typeof id==='string'&&id.startsWith(CLIENT_PREFIX);
const validClientId=id=>CLIENT_ID.test(id);
module.exports={sessionTag,assertSessionId,agentName,CLIENT_PREFIX,reservedClientId,validClientId};
