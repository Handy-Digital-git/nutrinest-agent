import axios from 'axios';
import https from 'https';

export const DEFAULT_SUPERMARKET = 'aldi';
export const SUPPORTED_SUPERMARKETS = [
  'aldi',
  'asda',
  'co-op',
  'iceland',
  'lidl',
  'marks-and-spencer',
  'morrisons',
  'ocado',
  'sainsburys',
  'tesco',
  'waitrose'
] as const;

export function getSelectedSupermarket() {
  const supermarket = (process.env.SUPERMARKET || DEFAULT_SUPERMARKET).trim().toLowerCase();

  if (!SUPPORTED_SUPERMARKETS.includes(supermarket as (typeof SUPPORTED_SUPERMARKETS)[number])) {
    throw new Error(
      `Unsupported SUPERMARKET \"${supermarket}\". Allowed values: ${SUPPORTED_SUPERMARKETS.join(', ')}`
    );
  }

  return supermarket;
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 6,
  maxFreeSockets: 6,
  keepAliveMsecs: 15000,
  timeout: 30000
});

const api = axios.create({
  timeout: 20000,
  httpsAgent,
  headers: {
    'User-Agent': 'NutriNestAgent/1.0 (+https://example.com)'
  }
});

async function getWithRetry(url: string, attempts = 6) {
  let backoff = 350;
  for (let i = 0; i < attempts; i++) {
    try {
      return await api.get(url);
    } catch (err: any) {
      const status = err?.response?.status as number | undefined;
      const code = (err?.code || err?.message || '').toString().toLowerCase();

      if (status === 429) {
        const ra = err?.response?.headers?.['retry-after'];
        const waitMs = ra ? Math.min(10000, (parseInt(ra, 10) || 0) * 1000) : 1000;
        if (i < attempts - 1) {
          await sleep(waitMs);
          continue;
        }
      }

      const transient = (
        code.includes('socket hang up') ||
        code.includes('econnreset') ||
        code.includes('etimedout') ||
        code.includes('eai_again') ||
        code.includes('econnaborted') ||
        code.includes('timeout') ||
        status === 500 || status === 502 || status === 503 || status === 504
      );

      if (i < attempts - 1 && transient) {
        const jitter = Math.floor(Math.random() * 200);
        await sleep(backoff + jitter);
        backoff = Math.min(backoff * 2, 2500);
        continue;
      }
      // Final attempt: disable keep-alive to use a fresh socket
      if (i === attempts - 1) {
        const freshAgent = new https.Agent({ keepAlive: false, timeout: 30000 });
        return await axios.get(url, { timeout: 20000, httpsAgent: freshAgent, headers: { 'User-Agent': 'NutriNestAgent/1.0 (+https://example.com)' } });
      }
      throw err;
    }
  }
  throw new Error('Request attempts exhausted');
}

export async function fetchBarcodes(page: number, supermarket = getSelectedSupermarket()): Promise<string[]> {
  const url =
    'https://uk.openfoodfacts.org/cgi/search.pl?' +
    new URLSearchParams({
      search_simple: '1',
      action: 'process',
      json: '1',
      tagtype_0: 'countries',
      tag_contains_0: 'contains',
      tag_0: 'united-kingdom',
      tagtype_1: 'brands',
      tag_contains_1: 'contains',
      tag_1: supermarket,
      page: String(page),
      page_size: '100',
      fields: 'code'
    }).toString();

  const res = await getWithRetry(url, 5);
  const data = res?.data;
  if (!data || !Array.isArray((data as any).products)) {
    console.warn('⚠️ OFF search response missing products; treating as empty page', {
      url,
      status: res?.status,
      keys: data ? Object.keys(data) : null
    });
    return [];
  }
  return Array.from<string>(
    new Set(
      (data as any).products
        .map((p: any) => p?.code)
        .filter((c: any) => typeof c === 'string' && c.length > 0)
    )
  );
}