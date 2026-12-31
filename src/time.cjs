'use strict';

const ISO=()=>new Date().toISOString();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

module.exports={ISO,sleep};
