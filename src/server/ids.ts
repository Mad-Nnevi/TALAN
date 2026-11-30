import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Unambiguous lowercase alphabet (no 0/1/o/l/i): 31 symbols ^ 10 ≈ 8.2e14. Not a secret; just stable and short.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789".replace(/[ilo]/g, "");
export function newShortId(): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}
export const SHORT_ID_RE = /^[a-z2-9]{10}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TOKEN_PREFIX = "tlk";
const b64url = (b: Buffer) => b.toString("base64url");

/** tlk_<8 char public id>_<43 char secret>. Only sha256(secret) is stored. */
export function generateToken() {
  const publicId = b64url(randomBytes(6)).slice(0, 8).replace(/[-_]/g, "x");
  const secret = b64url(randomBytes(32));
  return { publicId, secret, token: `${TOKEN_PREFIX}_${publicId}_${secret}`, hash: sha256(secret) };
}
export function parseToken(raw: string): { publicId: string; secret: string } | null {
  const m = /^tlk_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/.exec(raw.trim());
  return m ? { publicId: m[1], secret: m[2] } : null;
}
export const maskToken = (publicId: string) => `${TOKEN_PREFIX}_${publicId}_••••••••`;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export function safeEqualHex(a: string, b: string) {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
