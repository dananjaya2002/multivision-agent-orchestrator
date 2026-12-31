'use strict';
const os=require('node:os'),crypto=require('node:crypto');
// Derived from the local OS user, never from MCP arguments.
function localOwnerId(){
 const info=os.userInfo();
 return crypto.createHash('sha256').update(process.platform+'|'+info.username+'|'+os.homedir()).digest('hex');
}
module.exports={localOwnerId};
