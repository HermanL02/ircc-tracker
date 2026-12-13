import { PrPortalClient } from './pr-portal.client.js';

type Route = { status?: number; body: unknown };

// A client whose sign-in is stubbed and whose HTTP calls answer from `routes` (keyed by path).
function client(routes: Record<string, Route>) {
  const requests: { url: string; method: string; headers: Record<string, string> }[] = [];
  const c = new PrPortalClient();
  const seams = c as unknown as { signIn: (e: string, p: string) => Promise<string>; http: typeof fetch };
  const signIns: [string, string][] = [];
  seams.signIn = async (e, p) => {
    signIns.push([e, p]);
    return 'id.jwt';
  };
  seams.http = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string> });
    const route = routes[path];
    if (!route) return new Response('not found', { status: 404 });
    return typeof route.body === 'string'
      ? new Response(route.body, { status: route.status ?? 200 })
      : Response.json(route.body, { status: route.status ?? 200 });
  }) as unknown as typeof fetch;
  return { c, requests, signIns };
}

const CASES = [{ id: 1234567, officeId: 4 }, { id: 7654321, officeId: null }];

describe('PrPortalClient', () => {
  it('signs in, then reads the cases and the documents of each case', async () => {
    const { c, requests, signIns } = client({
      '/v2/cases': { body: CASES },
      '/v2/cases/1234567/documents/': { body: [{ id: 77 }] },
      '/v2/cases/7654321/documents/': { body: [] },
    });
    const snapshot = await c.fetchSnapshot('a@b.c', 'pw');
    expect(snapshot).toEqual({ cases: CASES, documents: { '1234567': [{ id: 77 }], '7654321': [] } });
    expect(signIns).toEqual([['a@b.c', 'pw']]);
    expect(requests.map((r) => r.url)).toEqual([
      'https://api.prson-srpel.apps.cic.gc.ca/v2/cases',
      'https://api.prson-srpel.apps.cic.gc.ca/v2/cases/1234567/documents/',
      'https://api.prson-srpel.apps.cic.gc.ca/v2/cases/7654321/documents/',
    ]);
    for (const r of requests) {
      expect(r.method).toBe('GET');
      expect(r.headers.Authorization).toBe('Bearer id.jwt');
      expect(r.headers.Origin).toBe('https://prson-srpel.apps.cic.gc.ca');
    }
  });

  it('returns an empty snapshot for an account with no cases', async () => {
    const { c } = client({ '/v2/cases': { body: [] } });
    await expect(c.fetchSnapshot('a@b.c', 'pw')).resolves.toEqual({ cases: [], documents: {} });
  });

  it('fails the whole check when the cases request fails, without the token in the message', async () => {
    const { c } = client({ '/v2/cases': { status: 403, body: { message: 'Forbidden id.jwt' } } });
    await expect(c.fetchSnapshot('a@b.c', 'pw')).rejects.toThrow(/^PR portal GET \/v2\/cases returned 403$/);
  });

  it('fails the whole check when the documents of one case cannot be read', async () => {
    const { c } = client({
      '/v2/cases': { body: CASES },
      '/v2/cases/1234567/documents/': { body: [{ id: 77 }] },
      '/v2/cases/7654321/documents/': { status: 500, body: 'boom' },
    });
    await expect(c.fetchSnapshot('a@b.c', 'pw')).rejects.toThrow(/^PR portal GET \/v2\/cases\/7654321\/documents\/ returned 500$/);
  });

  it.each([
    ['an object', { message: 'maintenance' }],
    ['HTML', '<html>maintenance</html>'],
    ['cases without an id', [{ officeId: 4 }]],
  ])('rejects %s where the list of cases should be', async (_what, body) => {
    const { c } = client({ '/v2/cases': { body } });
    await expect(c.fetchSnapshot('a@b.c', 'pw')).rejects.toThrow('PR portal GET /v2/cases returned an unexpected body');
  });

  it('rejects a documents reply that is not a list', async () => {
    const { c } = client({ '/v2/cases': { body: [CASES[0]] }, '/v2/cases/1234567/documents/': { body: { error: 'x' } } });
    await expect(c.fetchSnapshot('a@b.c', 'pw')).rejects.toThrow('PR portal GET /v2/cases/1234567/documents/ returned an unexpected body');
  });
});
