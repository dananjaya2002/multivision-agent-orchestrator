'use strict';

const path=require('node:path');

const nextStep='Run multivision project init <project-key> from any terminal, then enter the full project folder path.';

function configOrUninitialized(c){
 try {return c.config();}
 catch(error){
  // Only the intentionally omitted built-in file is a first-run state.
  if(process.env.HSO_CONFIG||error.code!=='ENOENT'||error.path!==c.CONFIG_PATH||
     c.CONFIG_PATH!==path.join(c.ROOT,'organization.json'))throw error;
  return null;
 }
}

module.exports={configOrUninitialized,nextStep};
