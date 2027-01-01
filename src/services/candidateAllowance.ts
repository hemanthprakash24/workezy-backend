import { Schema,model, type ClientSession } from 'mongoose';

const usage = new Schema({
  owner:{type:String, required:true},
  hash:{type:String, required:true},
  period:{type:String, required:true},
  slot:{type:Number, required:true},
  state:{type:String,enum:['reserved','complete'],default:'reserved'},
  expiresAt:{type:Date,required:true,expires:0}
},{timestamps:true});
usage.index({owner:1,period:1,slot:1},{unique:true});
usage.index({owner:1,hash:1},{unique:true});
export const CandidateExtraction = model('CandidateExtraction',usage);

export async function reserveExtraction(owner:string,hash:string,now=new Date()){
  const limit=Number(process.env.CANDIDATE_MONTHLY_EXTRACTIONS??3);
  const period=now.toISOString().slice(0,7);
  if (!Number.isSafeInteger(limit) || limit<0 || limit>100) throw new Error('Invalid candidate extraction limit');
  for(let slot=0;slot<limit;slot++){
    try{
      const record=await CandidateExtraction.create({owner,hash,period,slot,expiresAt:new Date(now.getTime()+86400000)});
      return String(record._id);
    }catch(e:any){
      if(e?.code!==11000) throw e;
      const prior=await CandidateExtraction.findOne({owner,hash}).lean();
      if(prior){
        const message=prior.state==='complete'?'This document was already extracted. Review your profile.':'This document is already processing.';
        throw Object.assign(new Error(message),{statusCode:409});
      }
    }
  }
  throw Object.assign(new Error('Monthly allowance for new resume extractions reached. Profile corrections remain available.'),{statusCode:429});
}

export async function settleExtraction(id:string,success:boolean,session?:ClientSession){
  const filter={_id:id,state:'reserved' as const};
  if(!success) return CandidateExtraction.deleteOne(filter,{session});
  const result=await CandidateExtraction.updateOne(filter,{$set:{state:'complete',expiresAt:new Date(Date.now()+32*86400000)}},{session});
  if(!result.matchedCount) throw new Error('Extraction reservation no longer valid');
}
