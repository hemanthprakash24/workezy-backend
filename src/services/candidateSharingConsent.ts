/** Current, explicit permission; missing/legacy fields must never imply opt-in. */
export function agencySharingFilter() {
  return { 'consent.profileVisibility': { $in: ['public_to_agencies', 'confidential_anonymous'] as const }, 'consent.allowResumeSharing': true };
}

export function hasAgencySharingConsent(candidate: any): boolean {
  const consent = candidate?.consent;
  return consent?.allowResumeSharing === true &&
    (consent?.profileVisibility === 'public_to_agencies' || consent?.profileVisibility === 'confidential_anonymous');
}

/** A direct application can authorize this requirement only without making the profile publicly searchable. */
export function hasApplicationSharingConsent(candidate: any, scope: unknown): boolean {
  return candidate?.consent?.allowResumeSharing === true &&
    (scope === 'requirement_only' || scope === 'public_to_agencies');
}
