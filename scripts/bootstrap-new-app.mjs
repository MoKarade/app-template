#!/usr/bin/env node
/**
 * 1-command factory script to scaffold a new unified Hubperso ecosystem app from app-template.
 * Usage:
 *   npm run bootstrap -- --id=<slug> --name="..." --domain=<slug>.hubperso.com --prefix=<xx> --cap-cad=2 [--provision-gcp]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_ROOT = path.resolve(__dirname, '..');

const SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;
const PREFIX_RE = /^[a-z][a-z0-9]{1,7}$/;
const DOMAIN_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  'playwright-report',
  'test-results',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.css',
  '.yml',
  '.yaml',
  '.rules',
  '.example',
  '',
]);

export function parseBootstrapArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (raw === '--provision-gcp') {
      args.provisionGcp = true;
      continue;
    }
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) continue;
    const key = raw.slice(2, eq);
    const val = raw.slice(eq + 1);
    args[key] = val;
  }

  const id = String(args.id ?? '').trim().toLowerCase();
  const name = String(args.name ?? '').trim();
  const domain = String(args.domain ?? `${id}.hubperso.com`).trim().toLowerCase();
  const prefix = String(args.prefix ?? id.slice(0, 2)).trim().toLowerCase();
  const capCad = Number(args['cap-cad'] ?? args.capCad ?? 2);
  const hostingSite = String(args['hosting-site'] ?? args.hostingSite ?? `${id}-hub`).trim().toLowerCase();
  const projectId = String(args['project-id'] ?? args.projectId ?? 'ecosystem-hubperso').trim();
  const ownerUid = String(args['owner-uid'] ?? args.ownerUid ?? '__OWNER_UID__').trim();
  const targetDir = args['target-dir']
    ? path.resolve(String(args['target-dir']))
    : path.resolve(TEMPLATE_ROOT, '..', id);

  if (!SLUG_RE.test(id)) {
    throw new Error(`Invalid --id "${id}": must match ${SLUG_RE}`);
  }
  if (!name || name.length > 40) {
    throw new Error('Invalid --name: required, 1..40 characters');
  }
  if (!DOMAIN_RE.test(domain)) {
    throw new Error(`Invalid --domain "${domain}"`);
  }
  if (!PREFIX_RE.test(prefix)) {
    throw new Error(`Invalid --prefix "${prefix}": must match ${PREFIX_RE}`);
  }
  if (!Number.isFinite(capCad) || capCad <= 0 || capCad > 100) {
    throw new Error(`Invalid --cap-cad "${capCad}": must be between 0 and 100`);
  }
  if (!SLUG_RE.test(hostingSite)) {
    throw new Error(`Invalid --hosting-site "${hostingSite}"`);
  }

  return {
    id,
    name,
    domain,
    prefix,
    capCad,
    hostingSite,
    projectId,
    ownerUid,
    targetDir,
    provisionGcp: Boolean(args.provisionGcp),
  };
}

function isExcludedPath(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized === 'scripts/bootstrap-new-app.mjs') return true;
  if (normalized === 'cloudrun/proxy/dist' || normalized.startsWith('cloudrun/proxy/dist/')) return true;
  const parts = normalized.split('/');
  return parts.some((p) => EXCLUDED_DIRS.has(p));
}

function replacePlaceholders(content, cfg) {
  let out = content
    .replaceAll('__APP_ID__', cfg.id)
    .replaceAll('__APP_NAME__', cfg.name)
    .replaceAll('__APP_DOMAIN__', cfg.domain)
    .replaceAll('__APP_HOSTING_SITE__', cfg.hostingSite)
    .replaceAll('__APP_TOKEN_PREFIX__', cfg.prefix)
    .replaceAll('__APP_CAP_CAD__', String(cfg.capCad));

  if (cfg.ownerUid && cfg.ownerUid !== '__OWNER_UID__') {
    out = out.replaceAll('__OWNER_UID__', cfg.ownerUid);
  }
  return out;
}

function copyAndTransformTree(srcDir, dstDir, relBase, cfg, stats) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  fs.mkdirSync(dstDir, { recursive: true });

  for (const entry of entries) {
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (isExcludedPath(relPath)) continue;

    const srcPath = path.join(srcDir, entry.name);
    const targetName = entry.name.replaceAll('__APP_ID__', cfg.id);
    const dstPath = path.join(dstDir, targetName);

    if (entry.isDirectory()) {
      copyAndTransformTree(srcPath, dstPath, relPath, cfg, stats);
      continue;
    }

    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    const isDotfile = entry.name.startsWith('.');
    if (TEXT_EXTENSIONS.has(ext) || isDotfile) {
      const raw = fs.readFileSync(srcPath, 'utf8');
      let transformed = replacePlaceholders(raw, cfg);

      if (relPath === 'package.json') {
        const pkg = JSON.parse(transformed);
        pkg.name = cfg.id;
        pkg.description = `${cfg.name} — Hubperso unified ecosystem app.`;
        if (pkg.scripts && 'bootstrap' in pkg.scripts) {
          delete pkg.scripts.bootstrap;
        }
        transformed = `${JSON.stringify(pkg, null, 2)}\n`;
      } else if (relPath === 'knip.json') {
        const knipCfg = JSON.parse(transformed);
        if (Array.isArray(knipCfg.entry)) {
          knipCfg.entry = knipCfg.entry.filter((e) => e !== 'scripts/bootstrap-new-app.mjs');
        }
        transformed = `${JSON.stringify(knipCfg, null, 2)}\n`;
      }

      fs.writeFileSync(dstPath, transformed, 'utf8');
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
    stats.filesCopied += 1;
  }
}

export function provisionGcpResources(cfg, runner = execFileSync) {
  const execOpts = { stdio: 'inherit', cwd: cfg.targetDir };

  let dbExists;
  try {
    runner('gcloud', ['--quiet', 'firestore', 'databases', 'describe', `--database=${cfg.id}`, `--project=${cfg.projectId}`], {
      stdio: 'ignore',
    });
    dbExists = true;
  } catch {
    dbExists = false;
  }

  if (!dbExists) {
    runner(
      'gcloud',
      [
        '--quiet',
        'firestore',
        'databases',
        'create',
        `--database=${cfg.id}`,
        '--location=nam5',
        '--type=firestore-native',
        '--delete-protection',
        `--project=${cfg.projectId}`,
      ],
      execOpts,
    );
  }

  try {
    runner(
      'firebase',
      ['hosting:sites:create', cfg.hostingSite, '--project', cfg.projectId, '--non-interactive'],
      execOpts,
    );
  } catch {
    // Hosting site may already exist
  }

  runner(
    'firebase',
    ['deploy', '--only', `firestore:${cfg.id},hosting:${cfg.hostingSite}`, '--project', cfg.projectId, '--non-interactive'],
    execOpts,
  );

  // Register the new app in the unified MCP gateway (`ecosystem-bus/mcpRegistry/{id}`)
  // so https://mcp.hubperso.com/api/mcp exposes it automatically without touching Gemini config.
  try {
    const token = runner('gcloud', ['auth', 'print-access-token', '--quiet'], { encoding: 'utf8' }).trim();
    if (token) {
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/ecosystem-bus/documents/mcpRegistry/${encodeURIComponent(cfg.id)}`;
      const nowIso = new Date().toISOString();
      const body = {
        fields: {
          appId: { stringValue: cfg.id },
          name: { stringValue: cfg.name },
          mcpUrl: { stringValue: `https://${cfg.domain}/api/mcp` },
          webUrl: { stringValue: `https://${cfg.domain}` },
          overviewTool: { stringValue: `${cfg.id}_overview` },
          enabled: { booleanValue: true },
          updatedAt: { stringValue: nowIso },
        },
      };
      runner('node', [
        '-e',
        `fetch(process.argv[1], { method: 'PATCH', headers: { Authorization: 'Bearer ' + process.argv[2], 'Content-Type': 'application/json' }, body: process.argv[3] }).then(r => { if (!r.ok) process.exit(1); })`,
        docUrl,
        token,
        JSON.stringify(body),
      ], { stdio: 'ignore' });
      console.log(`[bootstrap] Registered "${cfg.id}" in unified MCP gateway (https://mcp.hubperso.com/api/mcp)`);
    }
  } catch {
    console.warn(`[bootstrap] Warning: auto-registration in ecosystem-bus/mcpRegistry skipped (can be added via ecosystem_manage_registry).`);
  }
}

export function bootstrapNewApp(rawArgs, opts = {}) {
  const cfg = parseBootstrapArgs(rawArgs);
  const templateRoot = opts.templateRoot ?? TEMPLATE_ROOT;

  if (fs.existsSync(cfg.targetDir) && fs.readdirSync(cfg.targetDir).length > 0) {
    throw new Error(`Target directory already exists and is non-empty: ${cfg.targetDir}`);
  }

  const stats = { filesCopied: 0 };
  copyAndTransformTree(templateRoot, cfg.targetDir, '', cfg, stats);

  if (cfg.provisionGcp) {
    provisionGcpResources(cfg, opts.runner);
  }

  return {
    ...cfg,
    filesCopied: stats.filesCopied,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const res = bootstrapNewApp(process.argv.slice(2));
    console.log(
      `[bootstrap] Scaffolded "${res.name}" (${res.id}) -> ${res.targetDir} (${res.filesCopied} files)`,
    );
    console.log(`[bootstrap] Next: cd ${res.targetDir} && npm install && npm run build:engines && npm test`);
  } catch (err) {
    console.error(`[bootstrap] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
