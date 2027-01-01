import {Router, Response, NextFunction} from 'express';
import {createHash, randomBytes} from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose,{ClientSession} from 'mongoose';
import {requireAuth,AuthenticatedRequest,requireRole} from '../middleware/auth.js';
import {AuditLog} from '../models/AuditLog.js';
import {Agency} from '../models/Agency.js';
import {User} from '../models/User.js';
import {Client} from '../models/Client.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {Organization,Invitation,Assignment,teamRoles} from '../models/Organization.js';
import {Workspace,accessFor,effectiveSeats,teamsEnabled,canAddSeat,getSeatMembershipConfig,calculateSeatMembershipPricing,seatPurchaseBlockedReason,seatCountFromPlan,buildSeatMembershipTerms,hasActivePaidSeatPeriod} from '../services/organizationService.js';
import {NotificationDeliveryService} from '../services/notificationDeliveryService.js';
import {BillingService} from '../services/billingService.js';

const router=Router();
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
function check(ok:unknown,message='Action unavailable'): asserts ok {
  if (!ok) throw Object.assign(new Error(message),{statusCode:409});
}
const pending=(agencyId:string|mongoose.Types.ObjectId|undefined)=>({agencyId,used:false,expiresAt:{$gt:new Date()}});
const enabled=(_:AuthenticatedRequest,res:Response,next:NextFunction)=>teamsEnabled()?next():res.status(403).json({message:'Team management disabled'});

router.post('/accept',enabled,async(req,res,next)=>{
  try {
    const {token,password,fullName}=req.body;
    check(typeof token==='string' && /^[a-f0-9]{64}$/.test(token) && typeof password==='string' && password.length>=12 &&
      Buffer.byteLength(password)<=72 && typeof fullName==='string' && fullName.trim());
    const hash=digest(token);
    check(await Invitation.exists({digest:hash,used:false,expiresAt:{$gt:new Date()}}));
    const passwordHash=await bcrypt.hash(password,12);
    await mongoose.connection.transaction(async session=>{
      const invitation=await Invitation.findOneAndUpdate({digest:hash,used:false,expiresAt:{$gt:new Date()}},{$set:{used:true}},{session});
      check(invitation);
      const org=await Organization.findOne({agencyId:invitation.agencyId}).session(session);
      check(org && org.review==='verified' && canAddSeat(org,0));
      check(accessFor(org,String(invitation.sender))?.permissions.includes('manage'));
      check(await User.exists({_id:invitation.sender,agencyId:org.agencyId,status:'active'}).session(session));
      const [user]=await User.create([{agencyId:org.agencyId,email:invitation.email,fullName,passwordHash,
        role:'recruiter',isVerified:true}],{session});
      org.members.push({userId:user._id,role:invitation.role,active:true});
      await org.save({session});
      await AuditLog.create([{agencyId:org.agencyId,userId:user._id,entityType:'Organization',action:'invitation.accepted'}],{session});
    });
    res.status(201).json({success:true});
  }catch(e){next(e)}
});

router.use(requireAuth);
router.get('/review',requireRole('super_admin'),async(_,res,next)=>{
  try {
    const claims=await Organization.aggregate([
      {$match:{review:{$in:['pending','appealed']}}},{$limit:100},
      {$lookup:{from:Organization.collection.name,localField:'normalizedName',foreignField:'normalizedName',as:'similar'}},
      {$project:{agencyId:1,normalizedName:1,review:1,similarCount:{$subtract:[{$size:'$similar'},1]}}}
    ]);
    res.json({claims});
  }catch(e){next(e)}
});
router.patch('/review/:agencyId',enabled,requireRole('super_admin'),async(req:AuthenticatedRequest,res,next)=>{
  try{
    const {decision,reason,contactVerified}=req.body;
    check(['rejected','verified'].includes(decision) && typeof reason==='string' && reason.trim());
    const agencyId=req.params.agencyId; if(typeof agencyId!=='string') return res.sendStatus(400);
    await mongoose.connection.transaction(async session=>{
      const org=await Organization.findOne({agencyId}).session(session);
      check(org);
      if(decision==='verified'){
        check(contactVerified===true && await User.exists({_id:org.owner,agencyId,isVerified:true}).session(session));
        if(org.businessKey) check(!await Organization.exists({agencyId:{$ne:agencyId},businessKey:org.businessKey,review:'verified'}).session(session),'Verified claim conflict');
      }
      org.review=decision;
      await org.save({session});
      await Agency.updateOne({_id:agencyId},{$set:{verificationStatus:decision,verifiedBy:req.user!.userId,verifiedAt:new Date()}},{session});
      await AuditLog.create([{agencyId,userId:req.user!.userId,entityType:'Organization',action:'review.'+decision,details:{reason}}],{session});
    });
    res.json({success:true});
  }catch(e){next(e)}
});

router.get('/',async(req:AuthenticatedRequest,res,next)=>{
  try {
    if(!req.organization) return res.sendStatus(403);
    const {agencyId,userId}=req.user!;
    const [org, agency, seatSettings, pricing] = await Promise.all([
      Organization.findOne({agencyId}),
      Agency.findById(agencyId).select('name verificationStatus walletBalanceRupees').lean(),
      getSeatMembershipConfig(),
      BillingService.getPricingSettings(),
    ]);
    const canFinance=req.organization.permissions.includes('finance')||req.organization.permissions.includes('spend');
    const membershipCheckoutEnabled=seatSettings.enabled && !seatSettings.paymentsPaused && teamsEnabled() &&
      req.organization.role==='owner' && org?.review==='verified' &&
      pricing.launchControls?.recruitmentPaymentsEnabled!==false && !pricing.launchControls?.pauseNewPayments;
    const members: Array<{userId: unknown; fullName?: string; email: string; role: string; active: boolean; spend: boolean}> = [];
    let pendingInvitations: Array<{_id: unknown; email: string; role: string; createdAt?: Date; expiresAt?: Date}> = [];
    if(org && req.organization.permissions.includes('manage')){
      const [users, invites] = await Promise.all([
        User.find({agencyId,_id:{$in:[org.owner,...org.members.map(m=>m.userId)]}}).select('fullName email status').lean(),
        Invitation.find(pending(agencyId)).select('email role createdAt expiresAt').sort({createdAt:-1}).lean(),
      ]);
      for(const u of users){
        const member=org.members.find(m=>m.userId.equals(u._id));
        members.push({
          userId:u._id,
          fullName:u.fullName,
          email:u.email,
          role:member?.role??'owner',
          active:u.status==='active' && !!accessFor(org,String(u._id)),
          spend:member?.spend??true,
        });
      }
      pendingInvitations = invites.map(inv => ({
        _id: inv._id,
        email: inv.email,
        role: inv.role,
        createdAt: inv.createdAt,
        expiresAt: inv.expiresAt,
      }));
    } else if (!org) {
      const u = await User.findById(userId).select('fullName email status').lean();
      if (u) {
        members.push({
          userId: u._id,
          fullName: u.fullName,
          email: u.email,
          role: req.organization.role || 'owner',
          active: u.status === 'active',
          spend: true,
        });
      }
    }
    const seats = org ? effectiveSeats(org) : 1;
    const usedSeats = org ? Math.min(seats,1+org.members.filter(m=>m.active).length) : 1;
    const availableSeats = org&&hasActivePaidSeatPeriod(org) ? Math.max(0, seats - usedSeats - pendingInvitations.length) : 0;
    res.json({
      success:true,
      ...req.organization,
      userId,
      organizationName: agency?.name || 'Workezzy Workspace',
      verificationStatus: agency?.verificationStatus || org?.review || 'pending',
      walletBalanceRupees: canFinance ? (agency?.walletBalanceRupees ?? 0) : undefined,
      plan:org?.plan??'solo',
      seats,
      usedSeats,
      availableSeats,
      expiresAt:org?.expiresAt,
      graceExpiresAt:org?.graceExpiresAt,
      nextPlan:org?.nextPlan,
      members,
      pendingInvitations,
      membership: {config:seatSettings.config,gstRatePercent:seatSettings.gstRatePercent,enabled:seatSettings.enabled,checkoutEnabled:membershipCheckoutEnabled},
      review:org?.review,
      teamsFeatureEnabled: teamsEnabled(),
      enabled:teamsEnabled() && !!org,
    });
  }catch(e){next(e)}
});

router.get('/membership/quote',async(req:AuthenticatedRequest,res,next)=>{
  try{
    if(!req.user?.agencyId || req.organization?.role!=='owner') return res.sendStatus(403);
    const seats=Number(req.query.seats);
    const {config,gstRatePercent,enabled,paymentsPaused}=await getSeatMembershipConfig();
    if(!Number.isSafeInteger(seats)||seats<1||seats>config.maxOrganizationSeats)
      return res.status(400).json({success:false,message:'Choose a valid whole number of seats.'});
    const [org,pricing]=await Promise.all([Organization.findOne({agencyId:req.user.agencyId}),BillingService.getPricingSettings()]);
    const quote=calculateSeatMembershipPricing(seats,config,gstRatePercent);
    let blockedReason:string|undefined;
    if(quote.paidSeats<1) blockedReason='Free seat selection requires no payment.';
    else {
      buildSeatMembershipTerms(seats,config,gstRatePercent);
      blockedReason=seatPurchaseBlockedReason(org,seats);
    }
    if(!enabled || paymentsPaused || pricing.launchControls?.recruitmentPaymentsEnabled===false || pricing.launchControls?.pauseNewPayments)
      blockedReason='Payments are currently paused by Super Admin.';
    res.json({success:true,quote,checkoutEnabled:!blockedReason,blockedReason});
  }catch(e){next(e)}
});
function change(permission:string,action:string,apply:(org:Workspace,req:AuthenticatedRequest,session:ClientSession)=>Promise<Record<string,unknown>|void>){
  return async(req:AuthenticatedRequest,res:Response,next:NextFunction)=>{
    try{
      if(!teamsEnabled() || !req.organization?.permissions.includes(permission)) return res.sendStatus(403);
      const {agencyId,userId}=req.user!;
      await mongoose.connection.transaction(async session=>{
        const org=await Organization.findOne({agencyId}).session(session);
        check(org && accessFor(org,userId)?.permissions.includes(permission));
        const details=await apply(org,req,session);
        org.revision++;
        await org.save({session});
        await AuditLog.create([{agencyId,userId,action,entityType:'Organization',details: details ?? undefined}],{session});
      });
      const send=res.locals.send;
      if(send) await send();
      res.json({success:true});
    }catch(e){next(e)}
  };
}
router.post('/invitations',change('manage','invited',async(org,req,session)=>{
  const {role,email}=req.body;
  check(teamRoles.includes(role) && typeof email==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  check(org.review==='verified');
  if(role==='administrator') check(org.owner.equals(req.user!.userId));
  const address=email.toLowerCase();
  const query=pending(org.agencyId);
  check(!await Invitation.exists({...query,email:address}).session(session));
  check(canAddSeat(org,await Invitation.countDocuments(query).session(session)),'No available seats');
  const token=randomBytes(32).toString('hex');
  const [invite]=await Invitation.create([{email:address,role,agencyId:org.agencyId,sender:req.user!.userId,
    digest:digest(token),expiresAt:new Date(Date.now()+86400000)}],{session});
  req.res!.locals.send=async()=>{
    try{
      const result=await NotificationDeliveryService.sendEmail({to:address,subject:'Workezzy team invitation',
        text:'Enter this invitation code in Workezzy within 24 hours: '+token});
      check(result.delivered,'Invitation delivery failed');
    }catch(e){
      await Invitation.updateOne({_id:invite._id,used:false},{$set:{expiresAt:new Date()}});
      throw e;
    }
  };
  return {invitationId:invite._id,role};
}));
router.patch('/members/:userId',change('manage','member.updated',async(org,req,session)=>{
  const member=org.members.find(m=>m.userId.equals(String(req.params.userId)));
  check(member && !member.userId.equals(req.user!.userId));
  const {active,role,spend}=req.body;
  if(member.role==='administrator' || role!==undefined || spend!==undefined) check(org.owner.equals(req.user!.userId));
  if(role!==undefined){check(teamRoles.includes(role));member.role=role}
  if(spend!==undefined){check(typeof spend==='boolean');member.spend=spend}
  if(active!==undefined){
    check(typeof active==='boolean');
    if(active && !member.active) check(canAddSeat(org,await Invitation.countDocuments(pending(org.agencyId)).session(session)));
    member.active=active;
  }
  await User.updateOne({_id:member.userId,agencyId:org.agencyId},{$inc:{tokenVersion:1}},{session});
  return {userId:member.userId,active,role,spend};
}));
router.post('/assignments',change('assign','assigned',async(org,req,session)=>{
  const {kind,resourceId,userId}=req.body;
  check(['client','requirement'].includes(kind) && typeof resourceId==='string' && typeof userId==='string');
  check(accessFor(org,userId)?.permissions.includes('recruit'));
  const agencyId=org.agencyId;
  const filter={_id:resourceId,agencyId};
  check(await (kind==='client'?Client.exists(filter):JobRequirement.exists(filter)).session(session));
  await Assignment.updateOne({agencyId,kind,resourceId},{$set:{userId}},{upsert:true,session});
  return {kind,resourceId,userId};
}));
router.post('/downgrade',change('transfer','renewal.changed',async(org,req)=>{
  const {config}=await getSeatMembershipConfig();
  const seats=Number(req.body.seats??seatCountFromPlan(req.body.plan));
  const current=org.seats;
  check(Number.isSafeInteger(seats) && seats>=1 && seats<=config.maxOrganizationSeats && seats<=current);
  org.nextPlan=seats===current ? undefined : 'seats_'+seats;
  return {plan:org.nextPlan};
}));
router.post('/appeal',change('transfer','review.appealed',async(org,req)=>{
  check(org.review==='rejected' && typeof req.body.reason==='string' && req.body.reason.trim());
  org.review='appealed';
  return {reason:req.body.reason.slice(0,500)};
}));
router.post('/transfer',change('transfer','owner.proposed',async(org,req)=>{
  const target=org.members.find(m=>m.userId.equals(String(req.body.userId)));
  check(target && accessFor(org,String(target.userId)));
  org.transferTo=target.userId;
  org.transferExpiresAt=new Date(Date.now()+3600000);
  return {target:target.userId};
}));
router.post('/transfer/confirm',change('recruit','owner.transferred',async(org,req,session)=>{
  const target=org.members.find(m=>m.userId.equals(req.user!.userId));
  check(target && org.transferTo?.equals(target.userId) && org.transferExpiresAt && org.transferExpiresAt>new Date());
  const previous=org.owner;
  const agencyId=org.agencyId;
  const user=await User.findOne({_id:target.userId,agencyId,status:'active',isVerified:true}).session(session);
  check(user);
  await User.updateOne({_id:previous,agencyId},{$set:{role:'recruiter'},$inc:{tokenVersion:1}},{session});
  await User.updateOne({_id:user._id,agencyId},{$set:{role:'agency_admin'},$inc:{tokenVersion:1}},{session});
  org.owner=user._id;
  target.userId=previous;
  target.role='administrator';
  target.spend=false;
  org.transferTo=undefined;
  org.transferExpiresAt=undefined;
  return {previous,owner:user._id};
}));
export default router;
