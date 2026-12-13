/**
 * Shared security helpers: fail-closed JWT secret validation and URL validation.
 */

export const MIN_JWT_SECRET_LENGTH = 32;
export const MAX_AVATAR_URL_LENGTH = 512;

/**
 * Validates JWT_SECRET from Worker bindings.
 * Fails closed (returns null + logs) if missing or shorter than 32 characters.
 */
export function getJwtSecret(env: { JWT_SECRET?: string } | undefined): string | null {
  const secret = env?.JWT_SECRET;
  if (typeof secret !== 'string' || secret.length < MIN_JWT_SECRET_LENGTH) {
    console.error('[security] JWT_SECRET is missing or shorter than 32 characters');
    return null;
  }
  return secret;
}

/**
 * Validates an avatar URL using the standard URL parser.
 * Allows https: only, rejects embedded credentials (username/password),
 * and enforces the 512-character length limit.
 */
export function validateAvatarUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  if (raw.length > MAX_AVATAR_URL_LENGTH) {
    return { ok: false, error: `avatar URL is too long (max ${MAX_AVATAR_URL_LENGTH} chars).` };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'avatar must be a valid https:// URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'avatar must be an https:// URL.' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'avatar URL must not contain embedded credentials.' };
  }

  return { ok: true, url: raw };
}
