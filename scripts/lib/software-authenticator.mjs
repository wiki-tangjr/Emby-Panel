/**
 * A deterministic software WebAuthn authenticator for browser checks.
 *
 * Headless Chrome's CDP virtual authenticator answers `credentials.create`
 * but parks every `credentials.get` ceremony forever, which made the Passkey
 * login / reauth / removal flows untestable. This helper forges real,
 * spec-valid ceremonies instead: registrations use a `none` attestation over
 * a freshly generated P-256 key, assertions sign `authData || sha256(clientData)`
 * exactly like a platform authenticator would. The private keys stay in Node,
 * so every later ceremony for the same credential verifies server-side.
 */
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest();

/* --- minimal CBOR encoder (maps keep insertion order) ---------------- */
function cborHead(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(value, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(value, 1); return b;
}
function cbor(value) {
  if (value instanceof Uint8Array) return Buffer.concat([cborHead(2, value.length), Buffer.from(value)]);
  if (typeof value === 'string') { const b = Buffer.from(value, 'utf8'); return Buffer.concat([cborHead(3, b.length), b]); }
  if (typeof value === 'number') {
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -value - 1);
  }
  if (value instanceof Map) {
    const parts = [cborHead(5, value.size)];
    for (const [k, v] of value) parts.push(cbor(k), cbor(v));
    return Buffer.concat(parts);
  }
  throw new Error('unsupported cbor value');
}

export class SoftwareAuthenticator {
  constructor() {
    /** credentialId (base64url) -> { privateKey, counter, rpId } */
    this.store = new Map();
  }

  clear() {
    this.store.clear();
  }

  /** Forge a `webauthn.create` ceremony with a `none` attestation. */
  create({ challenge, origin, rpId }) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = new Map([
      [1, 2], // EC2
      [3, -7], // ES256
      [-1, 1], // P-256
      [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))],
    ]);
    const credentialId = crypto.randomBytes(32);
    const authData = Buffer.concat([
      sha256(rpId),
      Buffer.from([0x45]), // UP | UV | AT
      Buffer.from([0, 0, 0, 0]),
      Buffer.alloc(16), // aaguid
      (() => { const b = Buffer.alloc(2); b.writeUInt16BE(credentialId.length); return b; })(),
      credentialId,
      cbor(cose),
    ]);
    const clientDataJSON = JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false });
    const attestationObject = cbor(new Map([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', new Uint8Array(authData)],
    ]));
    this.store.set(b64u(credentialId), { privateKey, counter: 0, rpId });
    return {
      id: b64u(credentialId),
      rawId: b64u(credentialId),
      clientDataJSON: b64u(clientDataJSON),
      attestationObject: b64u(attestationObject),
    };
  }

  /** Forge a `webauthn.get` assertion; `allow` empty means resident discovery. */
  get({ challenge, origin, rpId, allow = [] }) {
    const entries = [...this.store.entries()];
    const hit = allow.length ? entries.find(([id]) => allow.includes(id)) : entries[0];
    if (!hit) return null;
    const [id, entry] = hit;
    entry.counter += 1;
    const counterBuf = Buffer.alloc(4);
    counterBuf.writeUInt32BE(entry.counter);
    const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([0x05]), counterBuf]);
    const clientDataJSON = JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false });
    const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    // WebAuthn EC2 signatures are ASN.1/DER encoded (spec §8.2), and
    // @simplewebauthn/server parses them with AsnParser, so keep crypto.sign's
    // native DER output instead of flattening it to raw r||s.
    const signature = crypto.sign('sha256', signed, entry.privateKey);
    return {
      id,
      rawId: id,
      clientDataJSON: b64u(clientDataJSON),
      authenticatorData: b64u(authenticatorData),
      signature: b64u(new Uint8Array(signature)),
      userHandle: null,
    };
  }
}
