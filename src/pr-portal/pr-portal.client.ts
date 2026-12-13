import { Injectable } from '@nestjs/common';
import { signIn } from './cognito-srp.js';
import type { PrCase, PrSnapshot } from './lib/diff.js';

const SITE = 'https://prson-srpel.apps.cic.gc.ca';
const API = 'https://api.prson-srpel.apps.cic.gc.ca';
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const TIMEOUT_MS = 30_000;

// Reads the Permanent Residence Portal the way its own page does: sign in, list the cases,
// then list each case's documents. GET requests only; nothing on the portal is changed.
@Injectable()
export class PrPortalClient {
  // Replaced in tests.
  protected signIn: (email: string, password: string) => Promise<string> = (email, password) => signIn(email, password);
  protected http: typeof fetch = (input, init) => fetch(input, init);

  async fetchSnapshot(email: string, password: string): Promise<PrSnapshot> {
    const token = await this.signIn(email, password);

    const cases = await this.get('/v2/cases', token);
    const hasId = (c: unknown): c is PrCase =>
      !!c && typeof c === 'object' && ['string', 'number'].includes(typeof (c as { id?: unknown }).id);
    if (!Array.isArray(cases) || !cases.every(hasId)) throw unexpected('/v2/cases');

    // A failure here fails the whole check: a partial snapshot would look like removed documents.
    const documents: PrSnapshot['documents'] = {};
    for (const c of cases) {
      const path = `/v2/cases/${encodeURIComponent(String(c.id))}/documents/`;
      const list = await this.get(path, token);
      if (!Array.isArray(list)) throw unexpected(path);
      documents[String(c.id)] = list;
    }
    return { cases, documents };
  }

  // The parsed JSON body. Error messages carry the path and status only, never the token or the body.
  private async get(path: string, token: string): Promise<unknown> {
    const res = await this.http(`${API}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/plain, */*',
        Origin: SITE,
        Referer: `${SITE}/`,
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`PR portal GET ${path} returned ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw unexpected(path);
    }
  }
}

const unexpected = (path: string) => new Error(`PR portal GET ${path} returned an unexpected body`);
