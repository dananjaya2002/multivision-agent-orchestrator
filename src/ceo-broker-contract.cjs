'use strict';
// Static broker launch metadata; does not issue or validate a live grant.
const crypto=require('node:crypto');
const NAME='multivision_ceo';
const digest=grant=>crypto.createHash('sha256').update(grant).digest('hex');
module.exports={NAME,digest};
