import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanForSecretsAndPii } from '../../cloudrun/proxy/mcp-core/pii-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  'playwright-report',
  'test-results',
]);

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.rules', '.md', '.yml', '.html', '.css', '.example']);

function collectRepoFiles(dir: string, relBase = ''): Array<{ rel: string; full: string }> {
  const out: Array<{ rel: string; full: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (rel.startsWith('cloudrun/proxy/dist')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRepoFiles(full, rel));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (CODE_EXTS.has(ext) || entry.name.startsWith('.env')) {
        out.push({ rel, full });
      }
    }
  }
  return out;
}

describe('PII, Secrets, Dead-Bricks & Purity Guards', () => {
  it('blocks synthetic Google API keys, private tokens, emails, and exact GPS', () => {
    const fakeGoogleKey = ['AIzaSy', 'A'.repeat(33)].join('');
    const fakeJwt = ['eyJhbGciOiJSUzI1NiJ9', 'eyJzdWIiOiJ1MSJ9', 'sig1234567890'].join('.');
    const res = scanForSecretsAndPii({
      key: fakeGoogleKey,
      jwt: fakeJwt,
      coords: { lat: 45.5017, lng: -73.5673 },
    });
    expect(res.ok).toBe(false);
    expect(res.findings.map((f) => f.category)).toContain('google_api_key');
    expect(res.findings.map((f) => f.category)).toContain('private_token');
    expect(res.findings.map((f) => f.category)).toContain('exact_gps');
  });

  it('contains zero secrets, zero PII, zero TODOs, and zero legacy dead bricks across the repository', () => {
    const files = collectRepoFiles(REPO_ROOT);
    const forbiddenDeadBricks = [
      '@mokarade/hub-contract',
      '@mokarade/lia-ui',
      'next-auth',
      '@anthropic-ai/sdk',
      '@neondatabase',
      'drizzle-orm',
      'sortiesMemoryAI',
      'MEMORYAI_',
      'firebase-applet-config',
      'vercel.json',
      'https://hubperso.com/api',
      '/api/lia/',
    ];

    const todoMarker = ['TO', 'DO'].join('');
    const fixmeMarker = ['FIX', 'ME'].join('');

    for (const { rel, full } of files) {
      const content = fs.readFileSync(full, 'utf8');

      // Skip scanning guard test itself for the forbidden brick literal list
      if (rel !== 'tests/guards/piiAndSecretsGuard.test.ts') {
        const scan = scanForSecretsAndPii(content, {
          allowedEmailDomains: ['system.gserviceaccount.com'],
        });
        expect(scan.ok, `PII/secret found in ${rel}: ${JSON.stringify(scan.findings)}`).toBe(true);

        for (const brick of forbiddenDeadBricks) {
          expect(content.includes(brick), `Dead brick "${brick}" found in ${rel}`).toBe(false);
        }

        expect(new RegExp(`\\b(${todoMarker}|${fixmeMarker})\\b`).test(content), `Unresolved marker in ${rel}`).toBe(false);
      }
    }
  });

  it('enforces pure domain layer (0 React, 0 DOM, 0 window/localStorage, 0 network) and no browser Gemini calls', () => {
    const domainFiles = collectRepoFiles(path.join(REPO_ROOT, 'src', 'domain'), 'src/domain');
    expect(domainFiles.length).toBeGreaterThanOrEqual(3);

    const forbiddenInDomain = [
      /\bfrom\s+['"]react['"]/,
      /\bfrom\s+['"]react-dom['"]/,
      /\bfrom\s+['"]firebase\//,
      /\bwindow\b/,
      /\bdocument\b/,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bfetch\s*\(/,
    ];

    for (const { rel, full } of domainFiles) {
      const content = fs.readFileSync(full, 'utf8');
      for (const pattern of forbiddenInDomain) {
        expect(pattern.test(content), `Impure reference ${pattern} in ${rel}`).toBe(false);
      }
    }

    const srcFiles = collectRepoFiles(path.join(REPO_ROOT, 'src'), 'src');
    for (const { rel, full } of srcFiles) {
      const content = fs.readFileSync(full, 'utf8');
      expect(
        content.includes('generativelanguage.googleapis.com'),
        `Browser-direct Gemini call forbidden in ${rel}`,
      ).toBe(false);
    }
  });

  it('enforces default-deny, OWNER_UID, email_verified, updatedAt == request.time, and anti-apiKeys in Firestore rules', () => {
    const rules = fs.readFileSync(path.join(REPO_ROOT, 'firestore.__APP_ID__.rules'), 'utf8');
    expect(rules).toContain('allow read, write: if false;');
    expect(rules).toContain('request.auth.token.email_verified == true');
    expect(rules).toContain('__OWNER_UID__');
    expect(rules).toContain('updatedAt == request.time');
    expect(rules).toContain("!('apiKeys' in payload)");
  });
});
