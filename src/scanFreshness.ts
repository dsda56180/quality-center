/**
 * 扫描新鲜度：compile 之后跑 Trivy 会读到旧 jar，结果不能当作 CVE 验收证据。
 *
 * 这条判断必须同时覆盖“只扫 Trivy”和“全量扫描”，否则全量复扫会给出一份
 * 看起来完整、实际基于旧构建产物的报告。是否 stale 只看最近一次构建门禁，
 * 不看 run 阶段：阶段可能被后续工具拉回 fix/apply，但 compile 产物没变。
 */
export interface ScanFreshness {
  /** 本次扫描是否包含 Trivy */
  includesTrivy: boolean;
  /** 最近一次构建是否只做到 compile */
  compiledOnly: boolean;
  /** Trivy 结果能否作为 CVE 验收证据 */
  cveEvidenceValid: boolean;
  warning?: string;
}

export function scanFreshness(buildGate?: string, only?: readonly string[]): ScanFreshness {
  // only 缺省或空数组都表示全量扫描（scanProject 只在 length>0 时收窄来源）
  const includesTrivy = !only || only.length === 0 || only.includes('trivy');
  const compiledOnly = buildGate === 'compile';
  if (!includesTrivy || !compiledOnly) {
    return { includesTrivy, compiledOnly, cveEvidenceValid: true };
  }
  return {
    includesTrivy,
    compiledOnly,
    cveEvidenceValid: false,
    warning:
      '最近一次构建只到 compile；Trivy 可能读旧 jar，本次结果不能作为 CVE 验收证据。需要验收时先 quality_build（package）再复扫。'
  };
}
