'use strict';

function unavailableUsage(){return {available:false,input_tokens:null,output_tokens:null,cost:null,reason:'No verified usage adapter; never infer token counts or cost from runtime'};}

module.exports={unavailableUsage};
