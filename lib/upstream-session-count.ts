/**
 * Parse an upstream `session_count` without allowing an invalid observation to
 * overwrite the last valid local retention value.
 */
export function parseUpstreamSessionCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9999
    ? value
    : null;
}
