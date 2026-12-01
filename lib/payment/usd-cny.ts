/**
 * Exact USD -> CNY conversion for the recharge dialog.
 *
 * Upstream's `nr()` does the maths in scaled decimal integers so a $69.99 top-up
 * never lands on ¥503.9299999. The client needs the same number for display and
 * the server needs it to reject a tampered `amount_cny`, so the algorithm lives
 * here and both sides import it.
 *
 * Fixed-point pairs stay plain numbers: recharge amounts are at most a few
 * hundred dollars, so `digits` never approaches Number.MAX_SAFE_INTEGER.
 */

type Dec = { digits: number; scale: number };

/** Parse a decimal literal into {digits, scale} ("1.25" -> {125, 2}). */
function toDec(value: string | number): Dec {
  const text = typeof value === 'number' ? value.toString() : value.trim();
  if (!text) return { digits: 0, scale: 0 };
  const normalized = text.startsWith('.') ? `0${text}` : text;
  const match = normalized.match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match) return { digits: 0, scale: 0 };
  const sign = match[1] === '-' ? -1 : 1;
  const fraction = match[3] ?? '';
  return { digits: sign * Number(match[2] + fraction), scale: fraction.length };
}

function mul(a: Dec, b: Dec): Dec {
  return { digits: a.digits * b.digits, scale: a.scale + b.scale };
}

/** Round half away from zero to an integer. */
function round(dec: Dec): number {
  if (dec.scale === 0) return dec.digits;
  const negative = dec.digits < 0;
  const magnitude = Math.abs(dec.digits);
  const divisor = Math.pow(10, dec.scale);
  const quotient = Math.floor(magnitude / divisor);
  const rounded = (magnitude % divisor) * 2 >= divisor ? quotient + 1 : quotient;
  return negative ? -rounded : rounded;
}

/**
 * CNY total for a USD top-up, matching upstream's `nr(amount, usd2cny, fee_rate)`:
 * principal is rounded to cents first, then the percentage fee is rounded on those
 * cents, and finally any fixed fee (ours, not upstream's) is added.
 */
export function cnyFromUsd(amount: string | number, usd2cny: number, feeRate: number, feeFixed = 0): number {
  const amountDec = toDec(amount);
  const rateDec = toDec(usd2cny);
  if (amountDec.digits <= 0 || rateDec.digits <= 0) return 0;

  const cents = round(mul(mul(amountDec, rateDec), { digits: 100, scale: 0 }));
  const feeCents = round(mul({ digits: cents, scale: 0 }, toDec(feeRate)));
  const fixedCents = Math.round((Number.isFinite(feeFixed) ? feeFixed : 0) * 100);

  return (cents + feeCents + fixedCents) / 100;
}
