import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CyberCustomerAccount } from './cyberCustomer.js';
import { CyberCheckoutError, isCyberCustomerActive } from './cyberCustomerBilling.js';

const digest = (secret: string) => createHash('sha256').update(secret, 'utf8').digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export type CyberNativePlatform = 'android' | 'windows' | 'macos' | 'linux';
const limit = (account: any) => ['family_admin','family_member'].includes(account.accountType)
  ? Math.min(account.deviceLimit, 2) : account.deviceLimit;
export const getEffectiveDeviceLimit = limit;
export async function requireActiveCyberCustomer(account: any, now = new Date()) {
  if (!account || !isCyberCustomerActive(account, now)) throw new CyberCheckoutError(403, 'An active paid Cyber THaD subscription is required.');
  if (account.accountType === 'family_member') {
    const sponsor = account.invitedByCustomerId && await CyberCustomerAccount.findById(account.invitedByCustomerId).lean();
    if (!sponsor || !isCyberCustomerActive(sponsor, now) || !account.familyGroupId || account.familyGroupId !== sponsor.familyGroupId) {
      throw new CyberCheckoutError(403, 'Sponsoring family subscription is inactive.');
    }
  }
}
export function publicCyberDevice(device: any, now = new Date()) {
  return {
    id: device.id, label: device.label, kind: device.kind, enrolledAt: device.enrolledAt,
    platform: device.platform || null, connectedAt: device.connectedAt || null, lastSeenAt: device.lastSeenAt || null,
    status: device.connectedAt ? 'connected' : device.pairingExpiresAt && new Date(device.pairingExpiresAt) > now ? 'pairing_pending' : 'not_connected',
    healthReport: device.healthReport?.assessedAt ? {source:'user_reported', assessedAt:device.healthReport.assessedAt, settings: device.healthReport.settings} : null,
  };
}
export async function createCyberDevicePairing(customerId: string, input: {label:string;kind:'mobile'|'computer'}) {
  const now = new Date();
  const account = await CyberCustomerAccount.findById(customerId).lean();
  await requireActiveCyberCustomer(account, now);
  const code = secret(), id = randomUUID(), expiresAt = new Date(now.getTime() + 10 * 60_000);
  // Atomic capacity check; concurrent pairing requests cannot oversubscribe a plan.
  // Expired pending entries remain visible to the user until explicitly removed.
  const updated = await CyberCustomerAccount.updateOne({
    _id: customerId, subscriptionStatus: 'active', annualExpiresAt: {$gt: now}, deviceLimit: account!.deviceLimit,
    $expr: {$lt: [{$size: '$devices'}, limit(account)]},
  }, {$push: {devices: {id, label:input.label, kind:input.kind, enrolledAt:now, pairingHash:digest(code), pairingExpiresAt:expiresAt}}});
  if (!updated.modifiedCount) throw new CyberCheckoutError(409, 'Device limit reached or subscription changed.');
  return {deviceId:id, pairingCode:code, expiresAt, status:'pairing_pending'};
}
export async function activateCyberDevice(pairingCode: string, platform: CyberNativePlatform) {
  const now = new Date(), pairingHash = digest(pairingCode);
  const account = await CyberCustomerAccount.findOne({'devices.pairingHash': pairingHash}).lean();
  if (!account) throw new CyberCheckoutError(401, 'Invalid, expired or already used pairing code.');
  await requireActiveCyberCustomer(account, now);
  const device = account.devices.find(d=>d.pairingHash===pairingHash);
  const kind = platform==='android'?'mobile':'computer';
  if (!device || device.kind!==kind || !device.pairingExpiresAt || device.pairingExpiresAt<=now || device.connectedAt) throw new CyberCheckoutError(401, 'Invalid, expired or incompatible pairing code.');
  const credential = secret();
  const updated = await CyberCustomerAccount.updateOne({
    _id:account._id, subscriptionStatus:'active', annualExpiresAt:{$gt:now},
    devices:{$elemMatch:{id:device.id,pairingHash,pairingExpiresAt:{$gt:now},connectedAt:{$exists:false}}},
  }, {
    $set:{'devices.$.credentialHash':digest(credential),'devices.$.platform':platform,'devices.$.connectedAt':now,'devices.$.lastSeenAt':now},
    $unset:{'devices.$.pairingHash':1,'devices.$.pairingExpiresAt':1},
  });
  if (!updated.modifiedCount) throw new CyberCheckoutError(401,'Pairing already used or subscription changed.');
  return {deviceId:device.id,deviceCredential:credential,subscriptionExpiresAt:account.annualExpiresAt,status:'connected'};
}
export async function heartbeatCyberDevice(deviceId:string,credential:string) {
  const now=new Date(), credentialHash=digest(credential);
  const account=await CyberCustomerAccount.findOne({devices:{$elemMatch:{id:deviceId,credentialHash}}}).lean();
  if(!account)throw new CyberCheckoutError(401,'Invalid or revoked device credential.');
  await requireActiveCyberCustomer(account,now);
  const updated=await CyberCustomerAccount.updateOne({_id:account._id,subscriptionStatus:'active',annualExpiresAt:{$gt:now},devices:{$elemMatch:{id:deviceId,credentialHash}}},{$set:{'devices.$.lastSeenAt':now}});
  if(!updated.matchedCount)throw new CyberCheckoutError(403,'Device subscription changed.');
  return {status:'connected',subscriptionExpiresAt:account.annualExpiresAt,lastSeenAt:now};
}
export async function authenticateCyberDevice(deviceId: string, credential: string) {
  const now = new Date(), credentialHash = digest(credential);
  const account = await CyberCustomerAccount.findOne({ devices: { $elemMatch: { id: deviceId, credentialHash } } }).lean();
  if (!account) throw new CyberCheckoutError(401, 'Invalid or revoked device credential.');
  await requireActiveCyberCustomer(account, now);
  return { customerId: String(account._id), deviceId, account };
}
export async function revokeCyberDevice(customerId:string,deviceId:string) {
  const updated=await CyberCustomerAccount.updateOne({_id:customerId,'devices.id':deviceId},{$pull:{devices:{id:deviceId}}});
  if(!updated.modifiedCount)throw new CyberCheckoutError(404,'Device not found.');
}