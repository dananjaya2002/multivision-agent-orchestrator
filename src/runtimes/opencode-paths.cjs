'use strict';
const path=require('node:path');
function installedV2Path(localAppData=process.env.LOCALAPPDATA){
 return path.isAbsolute(localAppData||'')?path.join(localAppData,'Programs','OpenCode-v2.5.0','bin','opencode.exe'):null;
}
module.exports={installedV2Path};
