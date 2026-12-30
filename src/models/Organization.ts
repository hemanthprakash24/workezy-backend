import { Schema, model } from 'mongoose';

const id = Schema.Types.ObjectId;
export const teamRoles = ['administrator', 'manager', 'recruiter', 'finance'] as const;
const member = new Schema({
  userId: {type:id, required:true}, role:{type:String, enum:teamRoles, required:true},
  active:{type:Boolean, default:true}, spend:{type:Boolean, default:false}
}, {_id:false});

const workspace = new Schema({
  agencyId:{type:id, required:true, unique:true},
  owner:{type:id, required:true}, members:[member],
  plan:{type:String, default:'solo'}, version:{type:Number, default:1},
  seats:{type:Number, default:1}, paidSeats:{type:Number, default:0}, expiresAt:Date, graceExpiresAt:Date, cancelledAt:Date, nextPlan:String,
  seatAccessHoldFrom:Date, seatAccessHoldUntil:Date, seatAccessHoldReason:String,
  transferTo:id, transferExpiresAt:Date,
  normalizedName:{type:String, index:true}, businessKey:{type:String,index:true},
  primaryDomain:{type:String, index:true}, verifiedDomains:{type:[String], default:[]},
  isPublicEmailDomain:{type:Boolean, default:false}, adminExceptionApproved:{type:Boolean, default:false},
  review:{type:String, enum:['pending','verified','rejected','appealed'], default:'pending'},
  revision:{type:Number, default:0}
}, {timestamps:true, optimisticConcurrency:true});
workspace.index({businessKey:1,review:1},{unique:true,partialFilterExpression:{businessKey:{$type:'string'},review:'verified'}});
export const Organization = model('Organization', workspace);

const invite = new Schema({
  agencyId:{type:id,required:true}, sender:{type:id,required:true}, email:{type:String,required:true},
  role:{type:String,enum:teamRoles,required:true}, digest:{type:String,unique:true,required:true},
  expiresAt:{type:Date,required:true}, used:{type:Boolean,default:false}
},{timestamps:true});
invite.index({agencyId:1,email:1,used:1});
export const Invitation = model('OrganizationInvitation',invite);

const assignment = new Schema({
  agencyId:{type:id, required:true}, userId:{type:id,required:true},
  kind:{type:String,enum:['client','requirement'],required:true}, resourceId:{type:id,required:true}
},{timestamps:true});
assignment.index({agencyId:1,kind:1,resourceId:1},{unique:true});
export const Assignment = model('OrganizationAssignment',assignment);

export const MembershipPeriod = model('MembershipPeriod',new Schema({
  paymentId:{type:String,unique:true,required:true}, agencyId:{type:id,index:true,required:true},
  plan:String, version:Number, seats:Number, paidSeats:{type:Number, default:0},
  maxPaidSeatsIssuedInPeriod:{type:Number, default:0},
  basePrice:Number, startsAt:Date, expiresAt:Date, graceExpiresAt:Date, cancelledAt:Date
},{timestamps:true}));
