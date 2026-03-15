import { promises as fs } from 'fs';
import path from 'path';

type ProgressRecord = {
  completedPages: number[];
};

type ProgressStore = Record<string, ProgressRecord>;

const FILE_PATH = path.resolve(process.cwd(), '.agent-progress.json');

export async function loadProgress(key: string): Promise<Set<number>> {
  try {
    const raw = await fs.readFile(FILE_PATH, 'utf-8');
    const data: ProgressStore = JSON.parse(raw);
    const rec = data[key];
    return new Set<number>(rec?.completedPages || []);
  } catch {
    return new Set<number>();
  }
}

export async function saveProgress(key: string, pages: Set<number>): Promise<void> {
  let data: ProgressStore = {};
  try {
    const raw = await fs.readFile(FILE_PATH, 'utf-8');
    data = JSON.parse(raw);
  } catch {
    data = {};
  }
  data[key] = { completedPages: Array.from(pages).sort((a, b) => a - b) };
  await fs.writeFile(FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
}

export async function resetProgress(key?: string): Promise<void> {
  if (!key) {
    try { await fs.unlink(FILE_PATH); } catch {}
    return;
  }
  let data: ProgressStore = {};
  try {
    const raw = await fs.readFile(FILE_PATH, 'utf-8');
    data = JSON.parse(raw);
  } catch {
    data = {};
  }
  delete data[key];
  await fs.writeFile(FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
}
