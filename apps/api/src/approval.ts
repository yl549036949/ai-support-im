export const APPROVAL_OTHER_OPTION = '其他';

/** The system-owned custom-answer choice always appears exactly once, at the end. */
export function approvalOptions(options: string[]): string[] {
  return [...options.filter(option => option !== APPROVAL_OTHER_OPTION), APPROVAL_OTHER_OPTION];
}
