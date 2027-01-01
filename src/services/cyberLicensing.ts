import {model, Schema} from 'mongoose';
import {z} from 'zod';
import {Notification} from '../models/Notification.js';
import {Organization} from '../models/Organization.js';

const text=z.string().trim().min(1).max(80);
export const paidPlan=z.object({
  code:z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/).refine(v=>!/free|trial/i.test(v)),
  name:text.refine(v=>!/\b(free|trial|freemium)\b/i.test(v)),
  pricePaise:z.number().int().positive().safe(), employees:z.number().int().min(1).max(10000),
  devices:z.number().int().min(1).max(50), months:z.number().int().min(1).max(120)
}).strict();
export const catalog=z.object({
  plans:z.array(paidPlan).max(100).refine(p=>new Set(p.map(t=>t.code)).size===p.length),
  products:z.array(z.object({name:text.refine(n=>!/cyber.?shield/i.test(n)),description:z.string().trim().min(1).max(400)}).strict()).max(50),
  enabled:z.array(z.number().int().min(1).max(16)).max(16).refine(a=>new Set(a).size===a.length)
}).strict();
const settings=new Schema({snapshot:{type:Schema.Types.Mixed,required:true},actor:{type:String,required:true}},{timestamps:true});
export const CyberPolicy=model('CyberPolicy',settings);
export async function policy(){
  const latest=await CyberPolicy.findOne().sort({createdAt:-1,_id:-1}).lean();
  return catalog.parse(latest?.snapshot??{plans:[],products:[],enabled:[]});
}
const device=new Schema({id:{type:String,required:true},label:{type:String,required:true},
  kind:{type:String,enum:['mobile','computer'],required:true},consentedAt:Date},{_id:false});
const seat=new Schema({userId:{type:String,required:true},status:{type:String,enum:['invited','accepted'],required:true},
  acceptedAt:Date,devices:[device]},{_id:false});
const term=new Schema({
  agencyId:{type:String,required:true,index:true},paymentId:{type:String,required:true,unique:true},
  orderId:{type:String,required:true,unique:true},
  plan:{type:Schema.Types.Mixed,required:true},startsAt:{type:Date,required:true},expiresAt:{type:Date,required:true},
  revoked:{type:Boolean,default:false},revokedBy:String,seats:[seat],notified:[String]
},{optimisticConcurrency:true,timestamps:true});
term.pre('validate',function(){
 const p=paidPlan.parse(this.plan);
 if(this.expiresAt<=this.startsAt||this.seats.length>p.employees||
 new Set(this.seats.map(s=>s.userId)).size!==this.seats.length||
 this.seats.some(s=>s.devices.length>p.devices||(s.devices.length&&s.status!=='accepted')))throw Error('Invalid licence allocation');
});
export const CyberTerm=model('CyberTerm',term);
export const CyberIncident=model('CyberIncident',new Schema({
 agencyId:{type:String,required:true},userId:{type:String,required:true},engine:Number,findings:[String],
 at:{type:Date,default:Date.now,expires:30*86400}
}).index({agencyId:1,userId:1,at:-1}));

export const CyberAuditLog=model('CyberAuditLog',new Schema({
 agencyId:{type:String,index:true},
 actorUserId:{type:String,required:true},
 action:{type:String,required:true},
 targetId:{type:String},
 metadata:{type:Schema.Types.Mixed},
 at:{type:Date,default:Date.now,expires:365*86400}
}).index({agencyId:1,at:-1}));

export const CyberEmergencySos=model('CyberEmergencySos',new Schema({
 agencyId:{type:String,required:true,index:true},
 userId:{type:String,required:true},
 incidentType:{type:String,required:true},
 summary:{type:String,required:true},
 trustedContactName:{type:String},
 helplineProvided:{type:String,default:'1930 / https://cybercrime.gov.in'},
 at:{type:Date,default:Date.now}
}));

export const CyberKillSwitch=model('CyberKillSwitch',new Schema({
 agencyId:{type:String,required:true,unique:true,index:true},
 aiAgentsHalted:{type:Boolean,default:false},
 reason:{type:String,default:''},
 updatedByUserId:{type:String,required:true},
 updatedAt:{type:Date,default:Date.now}
}));

export async function recordCyberAudit(
 actorUserId:string,
 action:string,
 agencyId?:string,
 targetId?:string,
 metadata?:Record<string,unknown>
){
 return CyberAuditLog.create({actorUserId,action,agencyId,targetId,metadata});
}
export function isCurrent(t:InstanceType<typeof CyberTerm>|null,now=new Date()){
 return process.env.NODE_ENV==='test'&&(!process.env.APP_ENV||process.env.APP_ENV==='test')&&
 !!t&&!!t.orderId&&!!t.paymentId&&!t.revoked&&t.startsAt<=now&&now<t.expiresAt&&paidPlan.safeParse(t.plan).success;
}
// No public grant endpoint. Only a trusted reconciler may call this after release approval.
export async function applySettlement(order:{agencyId:string,plan:z.infer<typeof paidPlan>,orderId:string},
 receipt:{agencyId:string,product:string,orderId:string,paymentId:string,currency:string,amount:number,state:string,planCode:string}){
 if(process.env.NODE_ENV!=='test'||(process.env.APP_ENV&&process.env.APP_ENV!=='test')) throw Error('Commercial activation closed');
 const p=paidPlan.parse(order.plan);
 if(!receipt.paymentId||!order.orderId||receipt.orderId!==order.orderId||receipt.product!=='cybershield'||
 receipt.state!=='captured'||receipt.agencyId!==order.agencyId||receipt.currency!=='INR'||
 receipt.amount!==p.pricePaise||receipt.planCode!==p.code)throw Error('Unmatched settlement');
 const startsAt=new Date(),expiresAt=new Date(startsAt);
 expiresAt.setUTCDate(1);
 expiresAt.setUTCMonth(expiresAt.getUTCMonth()+p.months);
 const last=new Date(Date.UTC(expiresAt.getUTCFullYear(),expiresAt.getUTCMonth()+1,0));
 expiresAt.setUTCDate(Math.min(startsAt.getUTCDate(),last.getUTCDate()));
 const result=await CyberTerm.findOneAndUpdate({paymentId:receipt.paymentId},
 {$setOnInsert:{orderId:order.orderId,agencyId:order.agencyId,plan:p,startsAt,expiresAt}},{upsert:true,returnDocument:'after'});
 if(result.agencyId!==order.agencyId||result.orderId!==order.orderId||
 JSON.stringify(paidPlan.parse(result.plan))!==JSON.stringify(p))throw Error('Conflicting settlement');
 return result;
}

export async function sendExpiryNotices(now=new Date()){
 const cursor=CyberTerm.find({revoked:false,expiresAt:{$lte:new Date(+now+7*86400000)},notified:{$ne:'expired'}}).cursor();
 for await(const t of cursor){
  const phase=t.expiresAt<=now?'expired':'expiring';
  if(t.notified.includes(phase))continue;
  const org=await Organization.findOne({agencyId:t.agencyId}).select('owner').lean();
  if(!org)continue;
  for(const userId of new Set([String(org.owner),...t.seats.map(s=>s.userId)])){
   const key=String(t._id)+'-'+phase+'-'+userId;
   await Notification.updateOne({userId,'metadata.cyberNotice':key},{$setOnInsert:{
    userId,title:'CyberShield subscription '+phase,type:'warning',
    message:'Sponsored CyberShield coverage '+(phase==='expired'?'ended':'ends')+' at '+t.expiresAt.toISOString()+'. Contact your organization owner about renewal. Native device security remains unchanged.',
    metadata:{cyberNotice:key}
   }},{upsert:true});
  }
  t.notified.push(phase);await t.save();
 }
}
