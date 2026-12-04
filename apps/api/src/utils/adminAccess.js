/**
 * Admin Access - Check admin status and provide Pro plan access
 */

// Operator email allowlists are sourced from the environment and are EMPTY by
// default. This is the deliberate, open-source-safe lock that keeps self-hosters
// out of the platform-operator surface (CMS, Roadmap, Changelog, Updates,
// Resources, VIP plan access): with no env set, no account is ever an operator,
// regardless of any users.is_admin flag in a self-hosted database. Only the Root
// Cloud deployment sets ADMIN_EMAILS / VIP_EMAILS in its own environment.
//
// Format: comma-separated, e.g. ADMIN_EMAILS=founder@example.com,ops@example.com
function parseEmailList(raw) {
  if (!raw) return [];
  return raw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

// VIP emails always get full Consultancies / Pro plan access.
const VIP_EMAILS = parseEmailList(process.env.VIP_EMAILS);

// Admin emails are the only accounts allowed into the platform-operator surface.
const ADMIN_EMAILS = parseEmailList(process.env.ADMIN_EMAILS);

/**
 * Check if user email is in the VIP list
 * @param {string} email - User email address
 * @returns {boolean} True if email is in VIP list
 */

export function isVIPEmail(email) {
  if (!email) return false;
  return VIP_EMAILS.includes(email.toLowerCase());
}

/**
 * Check if user email is on the platform-operator (admin) allowlist.
 * Empty by default — self-hosted deployments set no ADMIN_EMAILS, so this
 * returns false for everyone and the admin surface stays locked.
 * @param {string} email - User email address
 * @returns {boolean} True if email is an allowlisted operator
 */
export function isAdminEmail(email) {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase());
}

/**
 * Check if user is admin (matches server.mjs pattern)
 * @param {Object} user - User object with id
 * @param {Object} supabase - Supabase client
 * @returns {Promise<boolean>} True if user is admin
 */
export async function checkAdmin(user, supabase) {
  if (!supabase) {
    console.error('[ADMIN_ACCESS] checkAdmin called without supabase client');
    return false;
  }
  if (!user || !user.id) {
    return false;
  }

  try {
    // Check users.is_admin field (matches server.mjs checkAdmin function)
    const { data: userData, error } = await supabase
      .from('users')
      .select('is_admin')
      .eq('id', user.id)
      .single();

    if (error || !userData) {
      return false;
    }
    
    return userData.is_admin === true;
  } catch (error) {
    console.error('[ADMIN_ACCESS] Error checking admin:', error);
    return false;
  }
}

/**
 * Check if user has VIP access
 * @param {Object} user - User object with id
 * @param {Object} supabase - Supabase client
 * @returns {Promise<boolean>} True if user is VIP
 */
export async function checkVIPAccess(user, supabase) {
  if (!supabase) {
    console.error('[ADMIN_ACCESS] checkVIPAccess called without supabase client');
    return false;
  }
  if (!user || !user.id) {
    return false;
  }

  try {
    // Check users.is_vip field
    const { data: userData, error } = await supabase
      .from('users')
      .select('is_vip')
      .eq('id', user.id)
      .single();

    if (error || !userData) {
      return false;
    }
    
    return userData.is_vip === true;
  } catch (error) {
    console.error('[ADMIN_ACCESS] Error checking VIP access:', error);
    return false;
  }
}

