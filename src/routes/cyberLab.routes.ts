// Isolated test process only. No entitlement, customer incident, notification or payment writes.
import {Router} from 'express';
import {model,Schema} from 'mongoose';
import {randomBytes,createHash} from 'node:crypto';
import {z} from 'zod';
import {AuthenticatedRequest,requireAuth} from '../middleware/auth.js';
import {analyze} from '../services/cyberEngines.js';

const invitation=model('CyberLabInvitation',new Schema({
 actor:String,identity:String,digest:{type:String,unique:true},engines:[Number],
 expiresAt:Date,acceptedAt:Date,revokedAt:Date,revokedBy:String
},{timestamps:true}));
const digest=(secret:string)=>createHash('sha256').update(secret).digest('hex');
const engine=z.number().int().min(1).max(16);
const identity=z.string().regex(/^[a-f0-9]{24}$/);
export const labEnabled=()=>process.env.NODE_ENV==='test'&&(!process.env.APP_ENV||process.env.APP_ENV==='test')&&process.env.CYBER_LAB==='isolated';
const lab=Router();
lab.use(requireAuth);
lab.post('/:operation',async(req:AuthenticatedRequest,res)=>{
 res.set('Cache-Control','private, no-store');
 const actor=req.user!.userId;
 if(!labEnabled())return res.sendStatus(404);
 try{
  const op=req.params.operation;
  if(op==='invite'||op==='revoke'){
   if(req.user!.role!=='super_admin')return res.sendStatus(403);
   if(op==='revoke'){
    const grant=await invitation.findOneAndUpdate({_id:identity.parse(req.body.id),revokedAt:null},{revokedBy:actor,revokedAt:new Date()});
    return res.sendStatus(grant?204:404);
   }
   const args=z.strictObject({identity,engines:z.array(engine).min(1).max(16)}).parse(req.body);
   const token=randomBytes(32).toString('hex');
   const grant=await invitation.create({...args,actor,digest:digest(token),expiresAt:new Date(Date.now()+86400000)});
   return res.status(201).json({id:grant.id,token,expiresAt:grant.expiresAt});
  }
  const current={identity:actor,revokedAt:null,expiresAt:{$gt:new Date()}};
  if(op==='accept'){
   const token=z.string().length(64).parse(req.body.token);
   const grant=await invitation.findOneAndUpdate({...current,digest:digest(token),acceptedAt:null},{acceptedAt:new Date()});
   return res.sendStatus(grant?204:403);
  }
  if(op==='evaluate'){
   const args=z.strictObject({engine,input:z.record(z.string(),z.unknown())}).parse(req.body);
   if(JSON.stringify(args.input).length>32768)return res.sendStatus(413);
   if(!await invitation.exists({...current,engines:args.engine,acceptedAt:{$ne:null}}))return res.sendStatus(403);
   return res.json({...analyze(args.engine,args.input),testing:true});
  }
  return res.sendStatus(404);
 }catch{return res.sendStatus(400)}
});
export default lab;
