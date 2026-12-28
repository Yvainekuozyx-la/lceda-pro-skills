#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SKILL_NAMES = ['lceda-online-edit', 'lceda-pcb-review'];
const SKIP_DIRS = new Set(['__pycache__', '.git', 'node_modules']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);

function shouldSkip(name) {
  return SKIP_DIRS.has(name) || SKIP_FILES.has(name) || name.endsWith('.pyc');
}

function collectFiles(rootDir, currentDir = rootDir, out = []) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (shouldSkip(entry.name)) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) collectFiles(rootDir, full, out);
    else if (entry.isFile()) out.push(path.relative(rootDir, full));
  }
  return out;
}

export function syncSkills({ repoRoot, targetDir, dryRun = false }) {
  const results = [];
  for (const skill of SKILL_NAMES) {
    const src = path.join(repoRoot, skill);
    if (!fs.existsSync(src)) {
      throw new Error(`Skill directory not found in repo: ${src}`);
    }
    const dst = path.join(targetDir, skill);
    const srcFiles = collectFiles(src).sort();
    const srcSet = new Set(srcFiles);

    let removed = 0;
    if (fs.existsSync(dst)) {
      const dstFiles = collectFiles(dst);
      for (const rel of dstFiles) {
        if (!srcSet.has(rel)) {
          if (!dryRun) fs.unlinkSync(path.join(dst, rel));
          removed += 1;
        }
      }
    }

    let copied = 0;
    for (const rel of srcFiles) {
      const from = path.join(src, rel);
      const to = path.join(dst, rel);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
      copied += 1;
    }

    results.push({ skill, source: src, destination: dst, copied, removed, dryRun });
  }
  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const targetDir = values.target
    ? path.resolve(values.target)
    : path.join(os.homedir(), '.agents', 'skills');

  const results = syncSkills({ repoRoot, targetDir, dryRun: Boolean(values['dry-run']) });
  console.log(JSON.stringify({ ok: true, targetDir, dryRun: Boolean(values['dry-run']), results }, null, 2));
}
