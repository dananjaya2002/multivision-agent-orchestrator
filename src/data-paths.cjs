'use strict';
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');

// Stable installation and data locations; no configuration or orchestration imports.
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.HSO_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'HerdrSessionOrchestrator'));
const LOCAL_CONFIG_PATH = path.join(DATA_DIR, 'setup', crypto.createHash('sha256').update(process.platform==='win32'?ROOT.toLowerCase():ROOT).digest('hex'), 'organization.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const LOCK_DIR = path.join(DATA_DIR, '.state-lock');
module.exports={ROOT,DATA_DIR,LOCAL_CONFIG_PATH,STATE_PATH,LOCK_DIR};
