#!/usr/bin/env node
/**
 * Zero-dependency Board data.json generator for local CLI & GitHub Actions (GitHub Pages).
 *
 * Usage:
 *   node scripts/build-board-index.mjs <board-dir> [--visibility=public,internal]
 */
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_V1 = 'studio.item/v1';

function parseArgs(argv) {
  let targetDir = '.';
  let visibilityFilter = null;
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--visibility=')) {
      visibilityFilter = arg
        .slice('--visibility='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (!arg.startsWith('--')) {
      targetDir = arg;
    }
  }
  return { targetDir: path.resolve(targetDir), visibilityFilter };
}

function isEnvelope(obj) {
  return (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    obj.schema === SCHEMA_V1 &&
    typeof obj.kind === 'string' &&
    typeof obj.id === 'string' &&
    obj.payload &&
    typeof obj.payload === 'object' &&
    !Array.isArray(obj.payload)
  );
}

function walkJsonFiles(baseDir, currentDir, out) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'snapshots') continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkJsonFiles(baseDir, full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json') && entry.name !== 'data.json') {
      const stat = fs.statSync(full);
      out.push({
        absPath: full,
        rel: path.relative(baseDir, full).replace(/\\/g, '/'),
        mtimeIso: stat.mtime.toISOString().slice(0, 19),
      });
    }
  }
}

function readJsonSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (err) {
    console.warn(`[build-board-index] Failed to parse JSON (${p}):`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

function folderCategory(rel) {
  const parts = rel.split('/');
  if (parts.length < 2) return '';
  return parts[parts.length - 2].replace(/^\d+[_-]/, '').trim();
}

function normalizeVisibility(v) {
  if (v === 'private' || v === 'draft') return 'private';
  if (v === 'public') return 'public';
  return 'internal';
}

const { targetDir, visibilityFilter } = parseArgs(process.argv);
const allowedVis = visibilityFilter && visibilityFilter.length > 0
  ? new Set(visibilityFilter.map((v) => normalizeVisibility(v)))
  : null;

const itemsDir = path.join(targetDir, 'items');
if (!fs.existsSync(itemsDir) || !fs.statSync(itemsDir).isDirectory()) {
  console.error(`[build-board-index] items/ directory not found in: ${targetDir}`);
  process.exit(1);
}

const files = [];
walkJsonFiles(itemsDir, itemsDir, files);

const existingData = readJsonSafe(path.join(targetDir, 'data.json'));
const boardConfig = readJsonSafe(path.join(targetDir, 'board.json'));
const prevMap = new Map();
for (const row of (existingData && Array.isArray(existingData.items) ? existingData.items : [])) {
  if (row && typeof row.id === 'string') prevMap.set(row.id, row);
}

const items = [];
for (const f of files) {
  const parsed = readJsonSafe(f.absPath);
  if (!parsed) continue;
  const id = (typeof parsed.id === 'string' && parsed.id) || path.basename(f.absPath, '.json');
  const prev = prevMap.get(id) || {};
  const vis = normalizeVisibility(parsed.visibility ?? prev.visibility);
  if (allowedVis && !allowedVis.has(vis)) continue;
  const cat = folderCategory(f.rel);
  const fileRef = `./items/${f.rel}`;
  if (isEnvelope(parsed)) {
    const meta = parsed.meta || {};
    const summary = parsed.summary ?? prev.summary ?? '';
    const entry = {
      ...meta,
      id,
      title: parsed.title || prev.title || id,
      category: cat || parsed.category || prev.category || '',
      summary,
      description: summary,
      tags: Array.isArray(parsed.tags) ? parsed.tags : (prev.tags || []),
      visibility: vis,
      updatedAt: parsed.updatedAt || prev.updatedAt || f.mtimeIso,
      file: fileRef,
      schema: SCHEMA_V1,
      kind: parsed.kind,
    };
    if (typeof entry.slideCount !== 'number' && Array.isArray(parsed.payload.slides)) {
      entry.slideCount = parsed.payload.slides.length;
    }
    items.push(entry);
  } else {
    const summary = parsed.summary || parsed.description || prev.summary || '';
    const entry = {
      ...prev,
      id,
      title: parsed.title || prev.title || id,
      category: cat || parsed.category || prev.category || '',
      summary,
      description: summary,
      tags: Array.isArray(parsed.tags) ? parsed.tags : (prev.tags || []),
      visibility: vis,
      updatedAt: parsed.updatedAt || prev.updatedAt || f.mtimeIso,
      file: fileRef,
    };
    if (Array.isArray(parsed.slides)) entry.slideCount = parsed.slides.length;
    else if (typeof parsed.slideCount === 'number') entry.slideCount = parsed.slideCount;
    if (typeof parsed.theme === 'string') entry.theme = parsed.theme;
    items.push(entry);
  }
}

items.sort((a, b) => {
  const codeA = typeof a.code === 'string' ? a.code : '';
  const codeB = typeof b.code === 'string' ? b.code : '';
  if (codeA && codeB && codeA !== codeB) return codeA.localeCompare(codeB, 'en', { numeric: true });
  if (codeA && !codeB) return -1;
  if (!codeA && codeB) return 1;
  const ua = String(a.updatedAt || '');
  const ub = String(b.updatedAt || '');
  if (ua !== ub) return ub.localeCompare(ua);
  return String(a.id).localeCompare(String(b.id));
});

const cfgObj = (boardConfig && typeof boardConfig === 'object') ? boardConfig : {};
const existObj = (existingData && typeof existingData === 'object') ? existingData : {};
const features = (cfgObj.features && typeof cfgObj.features === 'object') ? cfgObj.features : existObj.features;
const settings = (cfgObj.settings && typeof cfgObj.settings === 'object') ? cfgObj.settings : existObj.settings;
const output = {
  schema_version: cfgObj.schema_version ?? existObj.schema_version ?? 2,
  title: cfgObj.title ?? existObj.title ?? 'Board',
  ...(features ? { features } : {}),
  ...(settings ? { settings } : {}),
  items,
};

const outPath = path.join(targetDir, 'data.json');
fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(`[build-board-index] Generated ${outPath} (items: ${items.length} entries)`);
