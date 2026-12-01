/**
 * Local digital-currency recharge channel.
 *
 * Upstream hands the payer a hosted crypto gateway (`POST /api/v1/pay/crypto`)
 * that answers with a wallet address. We have no such gateway: the address is
 * configured by the operator in the console and the transfer is confirmed by
 * hand (the admin 确认到账 action), so the money flow stays entirely ours.
 *
 * The wire shape of `GET /api/shop/pay-info` still mirrors upstream's
 * `chains: [{ chain, supported_tokens: [...] }]` so the copied dialog markup
 * reads it unchanged; `lib/payment/crypto.ts` is the only place that knows the
 * extra `address` behind each token.
 */

export type CryptoToken = {
  /** Ticker shown on the pill, e.g. `USDT`. */
  token: string;
  /** Deposit address the payer sends to. */
  address: string;
};

export type CryptoChain = {
  /** Network label shown on the pill, e.g. `TRC20`. */
  chain: string;
  supported_tokens: string[];
  /** Same list with addresses, only used server side. */
  tokens: CryptoToken[];
};

const MAX_TOKENS_PER_CHAIN = 32;

function clean(value: unknown, limit = 64): string {
  return String(value ?? '').trim().slice(0, limit);
}

/**
 * Parse the `recharge_crypto_chains` setting into usable channels.
 *
 * Malformed JSON, non-string fields and tokens without an address are dropped
 * instead of throwing: a half-finished console edit must never take the whole
 * pay-info endpoint down, it should just show fewer options.
 */
export function parseCryptoChains(raw: string | null | undefined): CryptoChain[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const chains: CryptoChain[] = [];
  for (const entry of parsed.slice(0, 16)) {
    const chain = clean((entry as { chain?: unknown })?.chain, 24);
    if (!chain) continue;

    const rawTokens = (entry as { tokens?: unknown })?.tokens;
    const tokens: CryptoToken[] = [];
    if (Array.isArray(rawTokens)) {
      for (const item of rawTokens.slice(0, MAX_TOKENS_PER_CHAIN)) {
        const token = clean((item as { token?: unknown })?.token, 16).toUpperCase();
        const address = clean((item as { address?: unknown })?.address, 190);
        if (!token || !address) continue;
        if (tokens.some((existing) => existing.token === token)) continue;
        tokens.push({ token, address });
      }
    }
    if (tokens.length === 0) continue;

    chains.push({ chain, supported_tokens: tokens.map((item) => item.token), tokens });
  }
  return chains;
}

/** The `chains` payload for `pay-info`: upstream's shape, addresses stripped. */
export function toPayInfoChains(chains: CryptoChain[]) {
  return chains.map((chain) => ({ chain: chain.chain, supported_tokens: chain.supported_tokens }));
}

/** Resolve one (chain, token) pair to its deposit address. */
export function findWalletAddress(chains: CryptoChain[], chain: string, token: string): string | null {
  const target = String(token ?? '').trim().toUpperCase();
  const found = chains.find((item) => item.chain === String(chain ?? '').trim());
  return found?.tokens.find((item) => item.token === target)?.address ?? null;
}

/** Serialize channels for storage, dropping anything the parser would reject. */
export function serializeCryptoChains(input: unknown): string {
  const chains: Array<{ chain: string; tokens: CryptoToken[] }> = [];
  if (Array.isArray(input)) {
    for (const entry of input.slice(0, 16)) {
      const chain = clean((entry as { chain?: unknown })?.chain, 24);
      if (!chain) continue;
      const rawTokens = (entry as { tokens?: unknown })?.tokens;
      const tokens: CryptoToken[] = [];
      if (Array.isArray(rawTokens)) {
        for (const item of rawTokens.slice(0, MAX_TOKENS_PER_CHAIN)) {
          const token = clean((item as { token?: unknown })?.token, 16).toUpperCase();
          const address = clean((item as { address?: unknown })?.address, 190);
          if (!token || !address) continue;
          if (tokens.some((existing) => existing.token === token)) continue;
          tokens.push({ token, address });
        }
      }
      if (tokens.length === 0) continue;
      chains.push({ chain, tokens });
    }
  }
  return JSON.stringify(chains);
}
