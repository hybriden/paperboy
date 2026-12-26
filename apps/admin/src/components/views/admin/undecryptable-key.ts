/** A key IS stored but the current MFA_SECRET / SESSION_SECRET can't open it.
 *  Saying "no key" here invites an admin to overwrite one nobody knew was there. */
export const UNDECRYPTABLE_KEY =
  "A key is saved but can't be read: MFA_SECRET (or SESSION_SECRET) changed since it was stored. Enter the key again, or restore the old secret.";
