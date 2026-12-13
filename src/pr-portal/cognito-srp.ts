import { createHash, createHmac, randomBytes } from 'node:crypto';

// Sign-in to the PR portal's AWS Cognito user pool with SRP (USER_SRP_AUTH), over plain HTTP.
// The password never leaves this process: Cognito only sees a proof derived from it.
// Written on node:crypto and checked against amazon-cognito-identity-js 6.3.12 (see the spec).

const REGION = 'ca-central-1';
const USER_POOL_ID = 'ca-central-1_1PhZGOrfX';
const CLIENT_ID = '4v47uajskmhp37d86l5fq3lt54';
const ENDPOINT = `https://cognito-idp.${REGION}.amazonaws.com/`;
// The portal's own page sends this with every sign-in.
const CLIENT_METADATA = { group: 'Clients' };
const TIMEOUT_MS = 20_000;

// The 3072-bit group from RFC 5054 appendix A, generator 2.
const N = BigInt(
  '0xFFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7EDEE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3BE39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF',
);
const G = 2n;

const hex = (n: bigint) => n.toString(16);
// Hex of a non-negative integer as Java's BigInteger.toByteArray would encode it.
const pad = (h: string) => (h.length % 2 ? `0${h}` : /^[89a-f]/i.test(h) ? `00${h}` : h);
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const shaHex = (h: string) => sha(Buffer.from(h, 'hex'));

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

const K = BigInt(`0x${shaHex(pad(hex(N)) + pad(hex(G)))}`);

// The public value A for the private value a.
export function srpA(a: bigint): bigint {
  return modPow(G, a, N);
}

// The 16-byte key that signs the password claim.
export function passwordKey(input: {
  poolName: string;
  userId: string;
  password: string;
  salt: string;
  srpB: string;
  a: bigint;
}): Buffer {
  const B = BigInt(`0x${input.srpB}`);
  if (B % N === 0n) throw new Error('PR portal sign-in failed: invalid server value');
  const u = BigInt(`0x${shaHex(pad(hex(srpA(input.a))) + pad(hex(B)))}`);
  const salt = hex(BigInt(`0x${input.salt}`));
  const x = BigInt(`0x${shaHex(pad(salt) + sha(`${input.poolName}${input.userId}:${input.password}`))}`);
  const base = (((B - K * modPow(G, x, N)) % N) + N) % N;
  const s = modPow(base, input.a + u * x, N);
  const prk = createHmac('sha256', Buffer.from(pad(hex(u)), 'hex')).update(Buffer.from(pad(hex(s)), 'hex')).digest();
  return createHmac('sha256', prk).update('Caldera Derived Key\x01').digest().subarray(0, 16);
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// e.g. "Thu Dec 3 04:05:06 UTC 2026": the day of the month is not zero-padded.
export function srpTimestamp(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const time = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(two).join(':');
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${time} UTC ${d.getUTCFullYear()}`;
}

interface CognitoReply {
  ChallengeName?: string;
  ChallengeParameters?: Record<string, string>;
  AuthenticationResult?: { IdToken?: string };
  __type?: string;
  message?: string;
}

async function cognito(action: string, body: unknown, fetchFn: typeof fetch): Promise<CognitoReply> {
  const res = await fetchFn(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': `AWSCognitoIdentityProviderService.${action}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const reply = (await res.json().catch(() => ({}))) as CognitoReply;
  if (!res.ok) {
    throw new Error(`PR portal sign-in failed: ${reply.__type ?? `HTTP ${res.status}`}: ${reply.message ?? 'no message'}`);
  }
  return reply;
}

// Signs in and returns the Cognito ID token, which the portal API takes as a bearer token.
export async function signIn(email: string, password: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const a = BigInt(`0x${randomBytes(128).toString('hex')}`);
  const init = await cognito(
    'InitiateAuth',
    {
      AuthFlow: 'USER_SRP_AUTH',
      ClientId: CLIENT_ID,
      AuthParameters: { USERNAME: email.trim().toLowerCase(), SRP_A: hex(srpA(a)) },
      ClientMetadata: CLIENT_METADATA,
    },
    fetchFn,
  );
  const p = init.ChallengeParameters;
  if (init.ChallengeName !== 'PASSWORD_VERIFIER' || !p?.SALT || !p.SRP_B || !p.SECRET_BLOCK || !p.USER_ID_FOR_SRP) {
    throw new Error(`PR portal sign-in failed: unexpected first step ${init.ChallengeName ?? '(none)'}`);
  }

  const poolName = USER_POOL_ID.split('_')[1];
  const key = passwordKey({ poolName, userId: p.USER_ID_FOR_SRP, password, salt: p.SALT, srpB: p.SRP_B, a });
  const timestamp = srpTimestamp(new Date());
  const signature = createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from(poolName + p.USER_ID_FOR_SRP), Buffer.from(p.SECRET_BLOCK, 'base64'), Buffer.from(timestamp)]))
    .digest('base64');

  const done = await cognito(
    'RespondToAuthChallenge',
    {
      ChallengeName: 'PASSWORD_VERIFIER',
      ClientId: CLIENT_ID,
      ChallengeResponses: {
        USERNAME: p.USER_ID_FOR_SRP,
        PASSWORD_CLAIM_SECRET_BLOCK: p.SECRET_BLOCK,
        TIMESTAMP: timestamp,
        PASSWORD_CLAIM_SIGNATURE: signature,
      },
      ClientMetadata: CLIENT_METADATA,
    },
    fetchFn,
  );
  if (done.ChallengeName) throw new Error(`PR portal sign-in needs an extra step: ${done.ChallengeName}`);
  const token = done.AuthenticationResult?.IdToken;
  if (!token) throw new Error('PR portal sign-in failed: no ID token in the reply');
  return token;
}
