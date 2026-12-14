#!/usr/bin/env node
/**
 * Public-wording check for the Rewuu Feedback Forms GitHub App.
 *
 * Rewuu's public copy never uses certain phrases, and never names a competitor. This walks
 * the public copy (README, marketplace listing, worker source, config) and fails on a match,
 * so a phrase cannot slip in through a page, a comment template, or a listing draft.
 *
 * Usage: node scripts/wording-scan.mjs [--quiet]
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = new URL('..', import.meta.url).pathname;

// Built piece by piece so this file does not match itself if it is ever scanned.
const INTERVIEW = new RegExp(`\\b${'inter'}view(s|ed|ing)?\\b`, 'i');
const AI_GENERATOR = new RegExp(`\\bAI\\s+${'survey'}\\s+generator\\b`, 'i');
const CSAT = new RegExp(`\\b${'CS'}AT\\b`, 'i');
const NPS = new RegExp(`\\b${'NP'}S\\b`, 'i');
const RATINGS = new RegExp(`\\b${'rat'}ings?\\b`, 'i');
const FEEDBACK_ANALYTICS = new RegExp(`\\b${'feed'}back\\s+${'ana'}lytics\\b`, 'i');

const competitor = (name) => new RegExp(`\\b${name}\\b`, 'i');

export const BANNED = [
  { label: 'interview', pattern: INTERVIEW },
  { label: 'AI survey generator', pattern: AI_GENERATOR },
  { label: 'CSAT', pattern: CSAT },
  { label: 'NPS', pattern: NPS },
  { label: 'ratings', pattern: RATINGS },
  { label: 'feedback analytics', pattern: FEEDBACK_ANALYTICS },
  { label: 'competitor: typeform', pattern: competitor('typeform') },
  { label: 'competitor: surveymonkey', pattern: competitor('surveymonkey') },
  { label: 'competitor: qualtrics', pattern: competitor('qualtrics') },
  { label: 'competitor: hotjar', pattern: competitor('hotjar') },
  { label: 'competitor: delighted', pattern: competitor('delighted') },
  { label: 'competitor: nicereply', pattern: competitor('nicereply') },
  { label: 'competitor: retently', pattern: competitor('retently') },
  { label: 'competitor: asknicely', pattern: competitor('asknicely') },
  { label: 'competitor: medallia', pattern: competitor('medallia') },
  { label: 'competitor: sprinklr', pattern: competitor('sprinklr') },
  { label: 'competitor: formbricks', pattern: competitor('formbricks') },
  { label: 'competitor: jotform', pattern: competitor('jotform') },
];

const TEXT_EXTENSIONS = new Set(['.md', '.js', '.mjs', '.json', '.toml', '.yml', '.yaml', '.html', '.css', '.txt']);

/** Every banned phrase on every line of a piece of text. */
export function findBannedPhrases(text) {
  const findings = [];
  String(text)
    .split('\n')
    .forEach((line, index) => {
      for (const rule of BANNED) {
        if (rule.pattern.test(line)) {
          findings.push({
            line: index + 1,
            phrase: rule.label,
            text: line.trim().slice(0, 160),
          });
        }
      }
    });
  return findings;
}

async function* walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'test') continue;
      yield* walk(full);
      continue;
    }
    const extension = entry.name.slice(entry.name.lastIndexOf('.'));
    if (!TEXT_EXTENSIONS.has(extension)) continue;
    yield full;
  }
}

/** The public-copy files under a project root: README, listing, package, config, src. */
export async function publicCopyFiles(root = ROOT) {
  const files = [];
  for (const name of ['README.md', 'MARKETPLACE_LISTING.md', 'package.json', 'wrangler.toml']) {
    files.push(join(root, name));
  }
  for await (const file of walk(join(root, 'src'))) files.push(file);
  return files;
}

export async function scanPublicCopy(root = ROOT) {
  const findings = [];
  for (const file of await publicCopyFiles(root)) {
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    for (const finding of findBannedPhrases(text)) {
      findings.push({ file: relative(root, file), ...finding });
    }
  }
  return findings;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const findings = await scanPublicCopy(ROOT);
  if (findings.length === 0) {
    if (!process.argv.includes('--quiet')) {
      console.log('Wording check: clean. No banned phrases in public copy.');
    }
    process.exit(0);
  }
  console.error(`Wording check: ${findings.length} finding(s).`);
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.line}  [${finding.phrase}]  ${finding.text}`);
  }
  process.exit(1);
}
