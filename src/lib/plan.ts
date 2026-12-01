import type { LoanOfficer } from "./types";

export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "team@ownitsocial.com";

/** Loan officers who signed up on the website themselves (not added by Own It). */
export function isSelfSignup(lo: Pick<LoanOfficer, "signedUpAt" | "billing">): boolean {
  return !!(lo.signedUpAt || lo.billing);
}

/** When a self-signup loan officer joined, for the admin list. */
export function signedUpOn(lo: Pick<LoanOfficer, "signedUpAt" | "billing">): string | null {
  const iso = lo.signedUpAt ?? lo.billing?.signedUpAt;
  return iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;
}
