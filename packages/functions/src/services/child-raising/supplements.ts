/**
 * Which V0805 a child-raising request needs, and which parts of § 11 and
 * § 12 of the V0800 are asked: the branch table of the handover (v1.2
 * ch. 05, "Generate each required V0805 once"). Pure.
 *
 * An unknown answer never adds a form or takes one away: it is named for
 * staff to look at.
 */

export type SupplementReason =
  | 'step_or_foster'
  | 'applicant_role'
  | 'interrupted'
  | 'mixed_care'
  | 'other_parent_primary';

/** For staff. */
export const REASON_LABELS: Record<SupplementReason, string> = {
  step_or_foster: '§ 2: stepchild or foster child',
  applicant_role: '§ 11: father, civil partner or same-sex spouse applies',
  interrupted: '§ 11.1: care was interrupted',
  mixed_care: '§ 11.1: sole and joint care',
  other_parent_primary:
    '§ 11.2: the other parent provided most care, at least for a time',
};

export interface BranchInput {
  role?: string;
  children: { key: string; relation?: string }[];
  arrangement?: string;
  interrupted?: string;
  otherPrimary?: string;
}

export interface Branches {
  /** At most one per child, with every reason for it. */
  supplements: { childKey: string; reasons: SupplementReason[] }[];
  /** False: §§ 11.1–11.3 are skipped for this applicant or these children. */
  asks11: boolean;
  asks112: boolean;
  /** § 11.3: the other parent confirms, or a reason. */
  confirmation113: boolean;
  /** Continuous sole care goes on to § 13. */
  asks12: boolean;
  /** Unclear answers that could change the forms. */
  review: string[];
}

/** § 11: these applicants need a V0805 for each biological or adopted child. */
const SKIPS_11 = ['father', 'civil_partner', 'same_sex_spouse'];

const isStepOrFoster = ({ relation }: { relation?: string }) =>
  relation === 'step' || relation === 'foster';

export function branchesOf(input: BranchInput): Branches {
  const { role, children, arrangement, interrupted, otherPrimary } = input;
  const skips = SKIPS_11.includes(role ?? '');
  // "Die Fragen der Ziffer 11 sind für … leibliche Kinder / Adoptivkinder zu
  // beantworten": not where every child is a stepchild or foster child.
  const asks11 =
    !skips && !(children.length > 0 && children.every(isStepOrFoster));
  const split = interrupted === 'yes' || arrangement === 'mixed';
  const asks112 = asks11 && !split && arrangement === 'joint';

  const forAll: SupplementReason[] = [];
  if (asks11 && interrupted === 'yes') forAll.push('interrupted');
  if (asks11 && arrangement === 'mixed') forAll.push('mixed_care');
  // 'yes': to the earlier question, "at any time".
  if (asks112 && ['partly', 'mostly', 'yes'].includes(otherPrimary ?? ''))
    forAll.push('other_parent_primary');

  const supplements = children.flatMap((child) => {
    const { key, relation } = child;
    const reasons: SupplementReason[] = [];
    if (isStepOrFoster(child)) reasons.push('step_or_foster');
    if (skips && (relation === 'biological' || relation === 'adopted'))
      reasons.push('applicant_role');
    reasons.push(...forAll);
    return reasons.length ? [{ childKey: key, reasons }] : [];
  });

  const review: string[] = [];
  if (role === 'other' || role === 'unknown')
    review.push('§ 11: what the applicant is to the children is not clear.');
  if (children.some((c) => c.relation === 'unknown'))
    review.push('§ 2: what a child is to the applicant is not clear.');
  if (asks11) {
    if (arrangement === 'unknown')
      review.push('§ 11.1: sole or joint care is not known.');
    if (interrupted === 'unknown')
      review.push('§ 11.1: it is not known if care was interrupted.');
    if (asks112 && otherPrimary === 'unknown')
      review.push(
        '§ 11.2: it is not known if the other parent provided most care.'
      );
  }

  return {
    supplements,
    asks11,
    asks112,
    confirmation113: asks112 && interrupted === 'no' && otherPrimary === 'no',
    asks12: !asks11 || !(arrangement === 'sole' && interrupted === 'no'),
    review,
  };
}

/**
 * V0805 § 4.4: asked where the child was raised together for a time. OUR
 * READING of "applicable other-parent confirmation"; the handover does not
 * say when it applies.
 */
export const childConfirmation = (care: readonly { who?: string }[]): boolean =>
  care.some((c) => c.who?.startsWith('joint_'));
