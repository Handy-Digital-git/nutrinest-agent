import axios, { AxiosResponse } from 'axios';
import https from 'https';

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * ✅ Key changes:
 * - keepAlive: false (avoids stale socket reuse -> ECONNRESET)
 * - family: 4 (forces IPv4; helps on networks with flaky IPv6)
 * - slightly longer timeout + calmer retry backoff
 */
const baseAgent = new https.Agent({
  keepAlive: false,
  maxSockets: 3,
  timeout: 45000,
  family: 4,
});

const api = axios.create({
  timeout: 30000,
  // Agent here is used unless we override per request
  httpsAgent: baseAgent,
  headers: {
    'User-Agent': 'NutriNestAgent/1.0 (+https://example.com)',
    Accept: 'application/json',
  },
});

function isTransient(err: any) {
  const code = (err?.code || '').toString();
  const status = err?.response?.status as number | undefined;
  const msg = (err?.message || '').toString().toLowerCase();

  if (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ECONNABORTED' ||
    code === 'EPIPE'
  ) return true;

  if (status && [429, 500, 502, 503, 504].includes(status)) return true;

  // catch-all for node/axios wording
  if (msg.includes('socket hang up') || msg.includes('timeout')) return true;

  return false;
}

async function getWithRetry(url: string, attempts = 6): Promise<AxiosResponse<any>> {
  let backoff = 600;

  for (let i = 0; i < attempts; i++) {
    try {
      // ✅ fresh agent per attempt prevents any stale socket reuse
      const attemptAgent = new https.Agent({
        keepAlive: false,
        maxSockets: 1,
        timeout: 45000,
        family: 4,
      });

      return await api.get(url, {
        timeout: 30000,
        httpsAgent: attemptAgent,
        // Optional: avoid axios throwing for non-2xx so we can treat 404/0 status nicely
        validateStatus: () => true,
      });
    } catch (err: any) {
      if (i === attempts - 1 || !isTransient(err)) throw err;

      // Respect Retry-After on 429
      const status = err?.response?.status as number | undefined;
      if (status === 429) {
        const ra = err?.response?.headers?.['retry-after'];
        const waitMs = ra
          ? Math.min(20000, (parseInt(ra, 10) || 0) * 1000)
          : 2500 + Math.floor(Math.random() * 750);

        await sleep(waitMs);
        continue;
      }

      const jitter = Math.floor(Math.random() * 400);
      await sleep(backoff + jitter);
      backoff = Math.min(Math.floor(backoff * 1.6), 6000);
    }
  }

  throw new Error('Request attempts exhausted');
}

export async function enrichProduct(barcode: string) {
  const url = `https://world.openfoodfacts.org/api/v0/product/${barcode}.json`;

  const res = await getWithRetry(url, 6);

  // Because validateStatus always true, we need to handle status codes here
  if (res.status >= 500) {
    throw new Error(`OpenFoodFacts server error ${res.status}`);
  }

  // OFF returns JSON even for missing products with status: 0
  if (!res.data || res.data.status !== 1) return null;

  const p = res.data.product;
  const n = p.nutriments || {};

  const per100g: Record<string, number | null> = {};

  // Calories (map from energy-kcal)
  if (typeof n['energy-kcal_100g'] === 'number') {
    per100g.calories = n['energy-kcal_100g'];
  }

  const MAP: Record<string, string> = {
    fat_100g: 'fat',
    'saturated-fat_100g': 'saturated_fat',
    carbohydrates_100g: 'carbs',
    sugars_100g: 'sugar',
    fiber_100g: 'fiber',
    proteins_100g: 'protein',
    salt_100g: 'salt',
    sodium_100g: 'sodium',
    starch_100g: 'starch',

    // Vitamins
    'vitamin-a_100g': 'vitamin_a',
    'vitamin-b1_100g': 'vitamin_b1',
    'vitamin-b2_100g': 'vitamin_b2',
    'vitamin-b6_100g': 'vitamin_b6',
    'vitamin-b12_100g': 'vitamin_b12',
    'vitamin-c_100g': 'vitamin_c',
    'vitamin-d_100g': 'vitamin_d',
    'vitamin-e_100g': 'vitamin_e',
    'vitamin-k_100g': 'vitamin_k',

    // Minerals
    iron_100g: 'iron',
    calcium_100g: 'calcium',
    magnesium_100g: 'magnesium',
    zinc_100g: 'zinc',
    selenium_100g: 'selenium',
    iodine_100g: 'iodine',
    potassium_100g: 'potassium',
    phosphorus_100g: 'phosphorus',
  };

  for (const [offKey, appKey] of Object.entries(MAP)) {
    if (typeof n[offKey] === 'number') {
      per100g[appKey] = n[offKey];
    }
  }

  return {
    external_id: barcode,

    name: p.product_name || null,
    brand: p.brands || null,

    image_url: null,
    nutrition_image_url: null,

    package_grams: p.product_quantity || null,

    serving_grams: p.serving_quantity || null,
    serving_label: p.serving_size || null,

    nutriscore_grade: p.nutriscore_grade || null,
    nova_group: p.nova_group || null,

    ingredients_count: p.ingredients_n || null,
    ingredients: p.ingredients_text || null,

    popularity_key: typeof p.popularity_key === 'number' ? p.popularity_key : null,
    popularity_tags: Array.isArray(p.popularity_tags) ? p.popularity_tags : null,

    countries_tags: Array.isArray(p.countries_tags) ? p.countries_tags : null,

    per100g,
  };
}