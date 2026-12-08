/**
 * Attendance policy selection - shared by every attendance consumer
 * (Attendance Reports and Attendance & Analytics).
 *
 * Extracted from the reports route so no module ever picks a policy by its
 * own rules: specificity wins (Class/Department, then Campus, then Global)
 * and the dimension matches the person type. One selection path keeps the
 * percentage consistent across calendar, statistics and reports.
 */
import { db } from "@/lib/db";
import type { Policy } from "@/lib/attendance-reports";

export async function loadPolicies(): Promise<Policy[]> {
  const [rows] = await db.query(
    `SELECT id, name, person_type AS personType, scope_kind AS scopeKind,
            COALESCE(scope_value, '') AS scopeValue,
            late_grace_minutes AS lateGraceMinutes, full_day_minutes AS fullDayMinutes,
            half_day_threshold_minutes AS halfDayThresholdMinutes, break_minutes AS breakMinutes,
            leave_treatment AS leaveTreatment, half_day_treatment AS halfDayTreatment,
            unmarked_treatment AS unmarkedTreatment, field_duty_treatment AS fieldDutyTreatment,
            effective_from AS effectiveFrom, effective_to AS effectiveTo
       FROM attendance_policies
      WHERE is_active = 1
      ORDER BY scope_kind = 'Global' ASC, id ASC`,
  );
  return rows as unknown as Policy[];
}

/**
 * The policy in force for a person.
 *
 * Specificity wins, and the dimension matches the person type: a class
 * policy governs a student, a department policy governs a staff member.
 * Campus sits in between and Global is the fallback, so there is always
 * exactly one answer - a report never picks a policy at random.
 */
export function policyFor(
  policies: Policy[],
  personType: string,
  scope: { campus: string; className: string; department: string },
  from: string,
  to: string,
): Policy {
  const candidates = policies.filter(
    (policy) => policy.personType === personType && windowFits(policy, from, to),
  );

  const specific =
    personType === "Student"
      ? candidates.find((p) => p.scopeKind === "Class" && scope.className && p.scopeValue === scope.className)
      : candidates.find((p) => p.scopeKind === "Department" && scope.department && p.scopeValue === scope.department);

  if (specific) return specific;
  const campus = candidates.find((p) => p.scopeKind === "Campus" && scope.campus && p.scopeValue === scope.campus);
  if (campus) return campus;
  const global = candidates.find((p) => p.scopeKind === "Global");
  if (global) return global;
  return candidates[0] ?? fallbackPolicy(personType);
}

function windowFits(policy: Policy, from: string, to: string): boolean {
  const raw = policy as unknown as { effectiveFrom?: string; effectiveTo?: string };
  const start = raw.effectiveFrom ? String(raw.effectiveFrom).slice(0, 10) : "";
  const end = raw.effectiveTo ? String(raw.effectiveTo).slice(0, 10) : "";
  if (start && start > to) return false;
  if (end && end < from) return false;
  return true;
}

export function fallbackPolicy(personType: string): Policy {
  return {
    id: 0,
    name: "Default attendance policy",
    personType: personType as Policy["personType"],
    scopeKind: "Global",
    scopeValue: "",
    lateGraceMinutes: 10,
    fullDayMinutes: 480,
    halfDayThresholdMinutes: 240,
    breakMinutes: 30,
    leaveTreatment: "ExcludeFromDenominator",
    halfDayTreatment: "CountAsHalf",
    unmarkedTreatment: "ExcludeFromDenominator",
    fieldDutyTreatment: "CountAsAttended",
  };
}
