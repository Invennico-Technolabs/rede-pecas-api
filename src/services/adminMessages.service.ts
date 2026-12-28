import { getAdminByPhone } from '../models/adminUser.model.js';
import { getMessages, type Messages } from '../i18n/messages.js';

/**
 * Resolves the message set for replies to an admin's button taps, in the
 * alert language saved on their account (Portuguese when none is found).
 */
export async function resolveAdminMessages(adminPhone: string): Promise<Messages> {
  const admin = await getAdminByPhone(adminPhone);
  return getMessages(admin?.locale ?? 'pt');
}
