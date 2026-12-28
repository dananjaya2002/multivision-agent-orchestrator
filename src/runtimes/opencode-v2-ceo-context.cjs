'use strict';
const {contextProfile}=require('./opencode-v2-context.cjs');
async function ceoContextProfile(selected,options={}){return contextProfile(selected,{...options,role:'ceo'});}
module.exports={ceoContextProfile};
