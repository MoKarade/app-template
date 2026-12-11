import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computeOverview } from '../../src/domain/overview';
import { createEmptyWorkspaceState, parseWorkspaceState } from '../../src/domain/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('No Fake Data Guard', () => {
  it('initializes workspace state strictly empty/null without synthetic records', () => {
    const empty = createEmptyWorkspaceState();
    expect(empty).toEqual({
      schemaVersion: 1,
      revision: 0,
      items: [],
      dataAsOf: null,
      quality: null,
      updatedAt: null,
    });

    expect(parseWorkspaceState(null)).toEqual(empty);
    expect(parseWorkspaceState(undefined)).toEqual(empty);
    expect(parseWorkspaceState({ invalid: true })).toEqual(empty);
  });

  it('computes honest zero/null overview metrics on empty state', () => {
    const overview = computeOverview(createEmptyWorkspaceState(), '2026-12-11T12:00:00.000Z');
    expect(overview.isEmpty).toBe(true);
    expect(overview.totalItems).toBe(0);
    expect(overview.activeItems).toBe(0);
    expect(overview.archivedItems).toBe(0);
    expect(overview.totalAmount).toBeNull();
    expect(overview.categories).toEqual({});
    expect(overview.dataAsOf).toBeNull();
    expect(overview.quality).toBeNull();
    expect(overview.stale).toBe(false);
    expect(overview.ageHours).toBeNull();
  });

  it('contains no Math.random() or synthetic seed data in src/domain or src/store', () => {
    for (const dir of ['src/domain', 'src/store']) {
      const fullDir = path.join(REPO_ROOT, dir);
      for (const file of fs.readdirSync(fullDir)) {
        if (!file.endsWith('.ts')) continue;
        const content = fs.readFileSync(path.join(fullDir, file), 'utf8');
        expect(content.includes('Math.random('), `Math.random forbidden in ${dir}/${file}`).toBe(false);
      }
    }
  });
});
