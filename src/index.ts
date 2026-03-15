import 'dotenv/config';

import { fetchBarcodes, getSelectedSupermarket } from './fetchBarcodes';
import { enrichProduct } from './enrichProduct';
import { supabase } from './db';
import { loadProgress, saveProgress, resetProgress } from './progress';

const UK_COUNTRY_TAG = 'en:united-kingdom';
const WHITESPACE = /\s+/g;

function normalizeText(value: string | null | undefined) {
  return (value || '')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(WHITESPACE, ' ')
    .trim()
    .toLowerCase();
}

function getFoodIdentityKey(name: string | null | undefined, brand: string | null | undefined) {
  const normalizedName = normalizeText(name);
  const normalizedBrand = normalizeText(brand);

  if (!normalizedName || !normalizedBrand) {
    return null;
  }

  return `${normalizedBrand}::${normalizedName}`;
}

function escapeLikePattern(value: string) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function normalizeSupermarketBrand(supermarket: string) {
  return normalizeText(supermarket.replace(/-/g, ' '));
}

function matchesSelectedBrand(brand: string | null | undefined, supermarket: string) {
  const normalizedSelectedBrand = normalizeSupermarketBrand(supermarket);
  const normalizedBrand = normalizeText(brand);

  if (!normalizedBrand || !normalizedSelectedBrand) {
    return false;
  }

  if (normalizedBrand === normalizedSelectedBrand) {
    return true;
  }

  const brandParts = brand
    ?.split(',')
    .map(part => normalizeText(part))
    .filter(Boolean) || [];

  return brandParts.includes(normalizedSelectedBrand) || normalizedBrand.includes(normalizedSelectedBrand);
}

function hasTag(tags: string[] | null | undefined, expectedTag: string) {
  return Array.isArray(tags) && tags.some(tag => tag.toLowerCase() === expectedTag);
}

// ---------------------------------------------
// Helpers
// ---------------------------------------------

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Simple concurrency pool executor
async function mapWithConcurrency<T, R>(items: T[], limit: number, handler: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.max(1, limit) }, async () => {
    for (;;) {
      const i = index++;
      if (i >= items.length) break;
      try {
        results[i] = await handler(items[i], i);
      } catch {
        // ignore
      }
    }
  });
  await Promise.all(workers);
  return results;
}

// Retry-safe barcode fetch
async function safeFetch(page: number): Promise<string[]> {
  try {
    return await fetchBarcodes(page);
  } catch (err: any) {
    console.error('⚠️ Barcode fetch failed:', err.message);
    console.log('⏳ Retrying in 5s...');
    await sleep(5000);
    try {
      return await fetchBarcodes(page);
    } catch (e: any) {
      console.error('❌ Retry failed. Skipping page.');
      return [];
    }
  }
}

// Bulk fetch existing barcodes for this page to avoid per-item EXISTS calls
async function getExistingBarcodes(barcodes: string[]): Promise<Set<string>> {
  if (!barcodes.length) return new Set();
  const { data, error } = await supabase
    .from('foods')
    .select('external_id')
    .in('external_id', barcodes as any);
  if (error) {
    console.error('❌ Bulk exists check error:', error.message);
    return new Set();
  }
  return new Set((data || []).map((r: any) => r.external_id));
}

async function existsByNameAndBrand(food: any): Promise<boolean> {
  const identityKey = getFoodIdentityKey(food?.name, food?.brand);
  if (!identityKey || !food?.name || !food?.brand) {
    return false;
  }

  const { data, error } = await supabase
    .from('foods')
    .select('name, brand')
    .ilike('name', escapeLikePattern(food.name))
    .ilike('brand', escapeLikePattern(food.brand))
    .limit(10);

  if (error) {
    console.error('❌ Name/brand duplicate check error:', error.message);
    return false;
  }

  return (data || []).some((row: any) => getFoodIdentityKey(row.name, row.brand) === identityKey);
}

// Insert with logging
async function insertFood(food: any) {
  const { error } = await supabase
    .from('foods')
    .insert(food);

  if (error) {
    console.error('❌ Insert failed:', food.external_id, error.message);
    return false;
  }
  console.log('✅ INSERTED', food.external_id);
  return true;
}

// ---------------------------------------------
// Main Runner
// ---------------------------------------------

async function run() {
  const selectedSupermarket = getSelectedSupermarket();
  const MAX_PAGES = 50;

  // Single-page mode: process only one page then exit. PAGE defaults to 1.
  const SINGLE_PAGE = process.env.SINGLE_PAGE === '1';
  const SINGLE_PAGE_NUMBER = Math.max(1, parseInt(process.env.PAGE || '1', 10));
  const CONTINUOUS = process.env.CONTINUOUS === '1' && !SINGLE_PAGE;
  const CYCLE_DELAY_MS = Math.max(60000, parseInt(process.env.CYCLE_DELAY_MS || '3600000', 10));

  // Build a progress key tied to current crawl params
  const progressKey = `off-v4|brand=${selectedSupermarket}|country=${UK_COUNTRY_TAG}|page_size=100`;
  const useProgress = process.env.DISABLE_PROGRESS !== '1';

  console.log('🚀 NutriNest Agent Started');

  console.log(`🏪 Supermarket filter: ${selectedSupermarket}`);
  console.log(`🇬🇧 Country filter: ${UK_COUNTRY_TAG}`);
  if (CONTINUOUS) {
    console.log(`♻️ Continuous mode enabled (delay: ${CYCLE_DELAY_MS}ms)`);
  }

  if (useProgress && process.env.RESET_PROGRESS === '1') {
    await resetProgress(progressKey);
    console.log('🧹 Progress reset for key:', progressKey);
  }

  let cycle = 1;
  for (;;) {
    const completed = useProgress ? await loadProgress(progressKey) : new Set<number>();
    const seenBarcodes = new Set<string>();
    const seenFoodIdentityKeys = new Set<string>();
    let inserted = 0;
    let skipped = 0;
    let failed = 0;

    if (useProgress) {
      console.log(`🗂️ Progress key: ${progressKey} (completed pages: ${completed.size})`);
    } else {
      console.log('🗂️ Progress disabled for this run (DISABLE_PROGRESS=1)');
    }

    if (CONTINUOUS) {
      console.log(`\n🔁 Cycle ${cycle}`);
    }

    const processOnePage = async (page: number) => {
      if (useProgress && completed.has(page)) {
        console.log(`⏭️ Skipping completed page ${page}`);
        return;
      }
      console.log(`\n📄 Page ${page}`);
      const barcodes = await safeFetch(page);
      if (!barcodes.length && page > 3) {
        console.log('⚠️ No more results. Stopping.');
        return;
      }

      console.log(`🔍 Found ${barcodes.length} barcodes`);

      const existing = await getExistingBarcodes(barcodes);
      const duplicateInRun = barcodes.filter(barcode => seenBarcodes.has(barcode));
      const pending = barcodes.filter(barcode => !existing.has(barcode) && !seenBarcodes.has(barcode));
      for (const barcode of pending) {
        seenBarcodes.add(barcode);
      }
      if (existing.size) {
        console.log(`⏭️ Already in DB: ${existing.size}`);
        skipped += existing.size;
      }
      if (duplicateInRun.length) {
        console.log(`🧹 Duplicate barcodes skipped this run: ${duplicateInRun.length}`);
        skipped += duplicateInRun.length;
      }
      if (!pending.length) {
        console.log('✅ Page fully processed previously. Skipping.');
        await sleep(500);
        return;
      }

      const CONCURRENCY = 2;
      await mapWithConcurrency(pending, CONCURRENCY, async (barcode) => {
        try {
          await sleep(150 + Math.floor(Math.random() * 150));

          const food = await enrichProduct(barcode);
          if (!food) {
            failed++;
            console.log('⚠️ No data:', barcode);
            return;
          }

          if (!food.name || !food.brand) {
            skipped++;
            console.log('🛑 Skipped missing name or brand:', barcode);
            return;
          }

          if (!hasTag(food.countries_tags, UK_COUNTRY_TAG)) {
            skipped++;
            console.log('🇬🇧 Skipped non-UK product:', barcode);
            return;
          }

          if (!matchesSelectedBrand(food.brand, selectedSupermarket)) {
            skipped++;
            console.log('🏷️ Skipped wrong brand:', barcode);
            return;
          }

          const foodIdentityKey = getFoodIdentityKey(food.name, food.brand);
          if (foodIdentityKey && seenFoodIdentityKeys.has(foodIdentityKey)) {
            skipped++;
            console.log('🧹 Skipped duplicate name/brand in this run:', barcode);
            return;
          }

          if (await existsByNameAndBrand(food)) {
            skipped++;
            console.log('🗃️ Skipped duplicate name/brand already in DB:', barcode);
            return;
          }

          const ok = await insertFood(food);
          if (ok) {
            inserted++;
            if (foodIdentityKey) {
              seenFoodIdentityKeys.add(foodIdentityKey);
            }
          } else {
            failed++;
          }
        } catch (err: any) {
          failed++;
          const code = err?.code || '';
          const status = err?.response?.status;
          console.error('🔥 Product error:', barcode, code || status || err.message || err);
        }
      });

      console.log(`📊 Page ${page} summary:`);
      console.log(`   Inserted: ${inserted}`);
      console.log(`   Skipped:  ${skipped}`);
      console.log(`   Failed:   ${failed}`);

      await sleep(500);

      if (useProgress) {
        completed.add(page);
        await saveProgress(progressKey, completed);
      }
    };

    if (SINGLE_PAGE) {
      console.log(`▶️ Single-page mode enabled. Processing page ${SINGLE_PAGE_NUMBER} only.`);
      await processOnePage(SINGLE_PAGE_NUMBER);
    } else {
      for (let page = 1; page <= MAX_PAGES; page++) {
        await processOnePage(page);
      }
    }

    console.log('\n🏁 Agent Finished');
    console.log(`Total inserted: ${inserted}`);
    console.log(`Total skipped:  ${skipped}`);
    console.log(`Total failed:   ${failed}`);

    if (!CONTINUOUS) {
      return;
    }

    if (useProgress) {
      await resetProgress(progressKey);
      console.log(`🧹 Progress reset for next cycle: ${progressKey}`);
    }

    console.log(`⏳ Waiting ${CYCLE_DELAY_MS}ms before next cycle...`);
    await sleep(CYCLE_DELAY_MS);
    cycle++;
  }
}

// ---------------------------------------------

run().catch(err => {
  console.error('💥 Fatal crash:', err);
  process.exit(1);
});
