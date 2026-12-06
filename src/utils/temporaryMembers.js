/**
 * Temporary (24-hour) group member helpers.
 *
 * Mirrors TemporaryMembers on the API. Nothing here decides expiry —
 * the server owns that. These helpers only:
 *   * label a row correctly,
 *   * render the countdown the server already computed,
 *   * pick a colour that matches the rest of this app's badge language.
 *
 * Timezone rule: expiresAtUtc from the API is UTC, but the API serialises it
 * WITHOUT a trailing "Z" (System.Text.Json on a DateTime with Kind=Utc omits
 * the offset). `new Date("2026-12-07T10:00:00")` is therefore parsed as LOCAL
 * time, which would be wrong by the UTC offset.
 *
 * `parseUtcInstant` fixes that by appending "Z" when the string carries no
 * offset of its own. Every date in this file goes through it.
 */

export const TEMPORARY_WINDOW_HOURS = 24;

// ---------------------------------------------------------------------------
// Date parsing
// ---------------------------------------------------------------------------

/**
 * Parse an API timestamp that is known to be UTC.
 * Tolerates: missing milliseconds, missing "Z", a full ISO offset,
 * a numeric epoch, and a Date instance.
 */
export const parseUtcInstant = value => {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === 'number') {
    const fromEpoch = new Date(value);
    return Number.isNaN(fromEpoch.getTime()) ? null : fromEpoch;
  }

  const raw = String(value).trim();

  // Already carries a zone designator (Z or +05:00 / -07:00) -> trust it.
  const hasZone = /[zZ]$/.test(raw) || /[+-]\d{2}:?\d{2}$/.test(raw);

  const parsed = new Date(hasZone ? raw : `${raw}Z`);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// ---------------------------------------------------------------------------
// Countdown
// ---------------------------------------------------------------------------

/**
 * Whole minutes remaining, never negative.
 * Returns null for a permanent member.
 */
export const minutesRemaining = (expiresAtUtc, now = Date.now()) => {
  const expiry = parseUtcInstant(expiresAtUtc);

  if (!expiry) {
    return null;
  }

  return Math.max(0, Math.round((expiry.getTime() - now) / 60000));
};

/**
 * "23h 45m left" / "45m left" / "Expiring now"
 * Returns '' for a permanent member so callers can render it blindly.
 */
export const formatRemaining = (expiresAtUtc, now = Date.now()) => {
  const minutes = minutesRemaining(expiresAtUtc, now);

  if (minutes === null) {
    return '';
  }

  if (minutes <= 0) {
    return 'Expiring now';
  }

  if (minutes < 60) {
    return `${minutes}m left`;
  }

  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  return mins === 0 ? `${hours}h left` : `${hours}h ${mins}m left`;
};

/**
 * "Expires 7 Dec 2026, 3:40 PM" — the absolute instant, for the alert
 * shown right after adding.
 */
export const formatExpiry = expiresAtUtc => {
  const expiry = parseUtcInstant(expiresAtUtc);

  return expiry ? expiry.toLocaleString() : '';
};

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

export const isTemporaryMember = member => member?.isTemporary === true;

/**
 * Should this row still be shown? The server already filters expired guests,
 * so this is a belt-and-braces guard for a list that has been open on screen
 * while the 24 hours elapsed.
 */
export const isMemberVisible = (member, now = Date.now()) => {
  if (!isTemporaryMember(member)) {
    return true;
  }

  const minutes = minutesRemaining(member?.expiresAtUtc, now);

  return minutes === null ? true : minutes > 0;
};

/**
 * Badge colours, matched to the amber "warning" tone already used for the
 * External badge elsewhere in this app. Under one hour it switches to the
 * same red used for destructive actions.
 */
export const temporaryBadgeColors = (expiresAtUtc, isDark, now = Date.now()) => {
  const minutes = minutesRemaining(expiresAtUtc, now);
  const urgent = minutes !== null && minutes <= 60;

  if (urgent) {
    return {
      background: isDark ? '#4C1D1D' : '#FEE2E2',
      text: isDark ? '#FCA5A5' : '#B91C1C',
      border: isDark ? '#7F1D1D' : '#FECACA',
    };
  }

  return {
    background: isDark ? '#3B2F0B' : '#FEF3C7',
    text: isDark ? '#FCD34D' : '#B45309',
    border: isDark ? '#5A4612' : '#FDE68A',
  };
};

/** Ionicons glyph that pairs with the amber temp badge. */
export const TEMPORARY_MEMBER_ICON = 'hourglass-outline';
