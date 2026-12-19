import { describe,expect,it } from 'vitest';
import { Types } from 'mongoose';
import { Organization } from '../models/Organization.js';
import { accessFor,canAddSeat,effectiveSeats,normalizeClaim,membershipPlans } from '../services/organizationService.js';

const owner = new Types.ObjectId();
const recruiter = new Types.ObjectId();
const now = new Date(15000);
const workspace = () => new Organization({owner,agencyId:new Types.ObjectId(),seats:2,
  expiresAt:new Date(20000), members:[{userId:recruiter,role:'recruiter',active:true}]});

describe('organization seat boundaries',()=>{
  it('counts the owner and outstanding invitations',()=>{
    const org=workspace();
    expect(canAddSeat(org,0,now)).toBe(false);
    org.members[0].active=false;
    expect(canAddSeat(org,0,now)).toBe(true);
    expect(canAddSeat(org,1,now)).toBe(false);
  });
  it('suspends extra seats on expiry and preserves owner',()=>{
    const org=workspace();
    const expired=new Date(20000);
    expect(effectiveSeats(org,expired)).toBe(1);
    expect(accessFor(org,String(recruiter),expired)).toBeNull();
    expect(accessFor(org,String(owner),expired)?.role).toBe('owner');
    expect(org.members.length).toBe(1);
  });
  it('requires explicit permission to spend and checks suspension',()=>{
    const org=workspace();
    expect(accessFor(org,String(recruiter),now)?.permissions).toEqual(['recruit']);
    org.members[0].spend=true;
    expect(accessFor(org,String(recruiter),now)?.permissions).toContain('spend');
    org.members[0].active=false;
    expect(accessFor(org,String(recruiter),now)).toBeNull();
  });
  it('denies nonmembers',()=>expect(accessFor(workspace(),String(new Types.ObjectId()),now)).toBeNull());
  it('separates finance from recruiter access',()=>{
    const org=workspace();
    org.members[0].role='finance';
    expect(accessFor(org,String(recruiter),now)?.permissions).toEqual(['finance']);
  });
  it('normalizes review signals without using domain',()=>expect(normalizeClaim('TeAm, Alpha.')).toBe('teamalpha'));
  it('models total seats and base amount',()=>{
    expect(Object.values(membershipPlans).map(p=>p.seats)).toEqual([1,2,5,10]);
    expect(Object.values(membershipPlans).map(p=>p.basePrice)).toEqual([0,999,2499,4999]);
  });
});
