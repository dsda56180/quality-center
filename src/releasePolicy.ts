import * as fs from 'fs';
import * as path from 'path';

export interface ReleasePolicy {
  /** 至少要执行的测试用例数；低于该值最高只能 conditional */
  minExecutedTests: number;
  /** 是否要求至少执行一组测试；false 时 allow none 但仍不 ready */
  requireTests: boolean;
  /** 允许进入 ready 的最大人工项数；未配置时用 0 */
  maxManualItems: number;
}

const REL = path.join('.quality-center', 'release-policy.json');

const DEFAULTS: ReleasePolicy = {
  minExecutedTests: 10,
  requireTests: true,
  maxManualItems: 0
};

export function readReleasePolicy(root: string): ReleasePolicy {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, REL), 'utf8')) as Partial<ReleasePolicy>;
    return {
      minExecutedTests:
        typeof raw.minExecutedTests === 'number' && raw.minExecutedTests >= 0
          ? Math.floor(raw.minExecutedTests)
          : DEFAULTS.minExecutedTests,
      requireTests: typeof raw.requireTests === 'boolean' ? raw.requireTests : DEFAULTS.requireTests,
      maxManualItems:
        typeof raw.maxManualItems === 'number' && raw.maxManualItems >= 0
          ? Math.floor(raw.maxManualItems)
          : DEFAULTS.maxManualItems
    };
  } catch {
    return { ...DEFAULTS };
  }
}
