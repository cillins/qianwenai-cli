// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** Check this distribution's npm releases without sending account credentials. */
import { site } from '../site.js';

export type NodePackageManager = 'bun' | 'pnpm' | 'npm';

interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

function parseSemVer(v: string): SemVer {
  const cleaned = v.replace(/^v/, '').split('-')[0] ?? '';
  const parts = cleaned.split('.');
  return {
    major: parseInt(parts[0] ?? '0', 10) || 0,
    minor: parseInt(parts[1] ?? '0', 10) || 0,
    patch: parseInt(parts[2] ?? '0', 10) || 0,
  };
}

/**
 * Compare two semver strings by their numeric major.minor.patch segments.
 * Returns -1 if a < b, 1 if a > b, 0 if equal. Prerelease suffixes are ignored.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] < pb[key]) return -1;
    if (pa[key] > pb[key]) return 1;
  }
  return 0;
}

export async function fetchLatestVersion(): Promise<string | null> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${site.npmPackage}/latest`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!res.ok) return null;
    const pkg = (await res.json()) as { name?: string; version?: string };
    return pkg.name === site.npmPackage &&
      typeof pkg.version === 'string' &&
      /^\d+\.\d+\.\d+$/.test(pkg.version)
      ? pkg.version
      : null;
  } catch {
    // Unpublished, offline or malformed. Never block an unrelated command.
    return null;
  }
}

/**
 * Guess which package manager installed this CLI by inspecting the module
 * path. Matching requires real path separators on either side of the marker
 * directory so an incidental substring (e.g. `my.bun.demo`) can't trigger a
 * false positive.
 *
 *   .../.bun/install/global/node_modules/...  → bun
 *   .../node_modules/.pnpm/...                → pnpm
 *   anything else                             → npm (default fallback)
 *
 * Accepts an optional URL so tests can exercise each branch without mocking
 * `import.meta.url`.
 */
export function detectNodePackageManager(moduleUrl: string = import.meta.url): NodePackageManager {
  let path = moduleUrl;
  try {
    path = new URL(moduleUrl).pathname;
  } catch {
    // Non-URL input — fall back to raw string matching.
  }
  if (/[\\/]\.bun[\\/]/.test(path)) return 'bun';
  if (/[\\/]\.pnpm[\\/]/.test(path)) return 'pnpm';
  return 'npm';
}

export function getUpgradeHint(manager = detectNodePackageManager()): string[] {
  const command = manager === 'npm' ? 'npm install' : `${manager} add`;
  return ['To update, run:', `  ${command} -g ${site.npmPackage}@latest`];
}
