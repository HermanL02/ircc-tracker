import { passwordKey, signIn, srpA, srpTimestamp } from './cognito-srp.js';
import { SRP_VECTORS } from './cognito-srp.vectors.js';

type Call = { target: string; body: Record<string, any> };

// Answers InitiateAuth with a PASSWORD_VERIFIER challenge, then RespondToAuthChallenge with `second`.
function fakeFetch(opts: { second?: unknown; secondStatus?: number } = {}) {
  const calls: Call[] = [];
  const fn = (async (_url: unknown, init: RequestInit) => {
    const target = String((init.headers as Record<string, string>)['X-Amz-Target']).split('.')[1];
    calls.push({ target, body: JSON.parse(init.body as string) });
    if (target === 'InitiateAuth') {
      return Response.json({
        ChallengeName: 'PASSWORD_VERIFIER',
        ChallengeParameters: {
          SALT: SRP_VECTORS[0].salt,
          SRP_B: SRP_VECTORS[0].srpB,
          SECRET_BLOCK: Buffer.from('secret-block').toString('base64'),
          USER_ID_FOR_SRP: 'abc-uuid',
          USERNAME: 'abc-uuid',
        },
      });
    }
    return Response.json(opts.second ?? { AuthenticationResult: { IdToken: 'id.jwt' } }, { status: opts.secondStatus ?? 200 });
  }) as unknown as typeof fetch;
  return Object.assign(fn, { calls });
}

describe('cognito SRP', () => {
  it.each(SRP_VECTORS.map((v) => [v.salt[0], v] as const))(
    'derives the same key as amazon-cognito-identity-js 6.3.12 (salt starting with %s)',
    (_first, v) => {
      const key = passwordKey({ poolName: '1PhZGOrfX', userId: 'abc-uuid', password: 'dummyPass1', salt: v.salt, srpB: v.srpB, a: BigInt('0x' + v.a) });
      expect(key.toString('hex')).toBe(v.key);
    },
  );

  it('computes the public value A like the library', () => {
    expect(srpA(BigInt('0x' + SRP_VECTORS[0].a)).toString(16)).toBe(SRP_VECTORS[0].A);
  });

  it('formats the timestamp the way Cognito expects', () => {
    expect(srpTimestamp(new Date('2026-12-03T04:05:06Z'))).toBe('Thu Dec 3 04:05:06 UTC 2026');
  });

  it('lower-cases the email and sends the Clients group on both calls', async () => {
    const f = fakeFetch();
    await signIn('Someone@Example.COM', 'pw', f);
    expect(f.calls.map((c) => c.target)).toEqual(['InitiateAuth', 'RespondToAuthChallenge']);
    expect(f.calls[0].body.AuthParameters.USERNAME).toBe('someone@example.com');
    expect(f.calls[0].body.AuthFlow).toBe('USER_SRP_AUTH');
    expect(f.calls[0].body.ClientId).toBe('4v47uajskmhp37d86l5fq3lt54');
    expect(f.calls[0].body.ClientMetadata).toEqual({ group: 'Clients' });
    expect(f.calls[1].body.ClientMetadata).toEqual({ group: 'Clients' });
    expect(f.calls[1].body.ChallengeName).toBe('PASSWORD_VERIFIER');
    expect(f.calls[1].body.ChallengeResponses).toMatchObject({
      USERNAME: 'abc-uuid',
      PASSWORD_CLAIM_SECRET_BLOCK: Buffer.from('secret-block').toString('base64'),
    });
    expect(f.calls[1].body.ChallengeResponses.TIMESTAMP).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d\d:\d\d:\d\d UTC \d{4}$/);
    expect(f.calls[1].body.ChallengeResponses.PASSWORD_CLAIM_SIGNATURE).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });

  it('never sends the password', async () => {
    const f = fakeFetch();
    await signIn('a@b.c', 'hunter2secret', f);
    expect(JSON.stringify(f.calls)).not.toContain('hunter2secret');
  });

  it('returns the ID token', async () => {
    await expect(signIn('a@b.c', 'pw', fakeFetch())).resolves.toBe('id.jwt');
  });

  it('fails with the challenge name when Cognito asks for a second factor', async () => {
    await expect(signIn('a@b.c', 'pw', fakeFetch({ second: { ChallengeName: 'SMS_MFA' } }))).rejects.toThrow(
      'PR portal sign-in needs an extra step: SMS_MFA',
    );
  });

  it('reports a rejected password without echoing it', async () => {
    const f = fakeFetch({ secondStatus: 400, second: { __type: 'NotAuthorizedException', message: 'Incorrect username or password.' } });
    await expect(signIn('a@b.c', 'hunter2secret', f)).rejects.toThrow(
      /^PR portal sign-in failed: NotAuthorizedException: Incorrect username or password\.$/,
    );
  });
});
