/** A scripted reviewer must cite the evaluated input when rejecting a decision. */
export function reviewViolation(target: string, evidence: string, reason: string) {
  return { target, rule: "Support each proposed decision with current evidence", evidence, reason };
}
