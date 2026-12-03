import { PLAN_LIMITS } from "@/types/app"

// Landing-page copy about how long an Autopilot plan is, read from
// PLAN_LIMITS so the marketing promise can't drift from the real per-plan
// limit. The headline promise is the longest plan; every plan that gets
// less is named next to it.

const PLAN_NAMES = { starter: "Starter", pro: "Pro", agency: "Agency" } as const
type PlanId = keyof typeof PLAN_NAMES

const PLAN_IDS = Object.keys(PLAN_NAMES) as PlanId[]

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/** Longest Autopilot plan any tier gets, in days (the "30 days" in the headlines). */
export const AUTOPILOT_MAX_DAYS = Math.max(...PLAN_IDS.map((id) => PLAN_LIMITS[id].autopilot.days))

/** Plans that get the full-length plan, e.g. "Pro and Agency". */
export const AUTOPILOT_FULL_PLANS = joinNames(
  PLAN_IDS.filter((id) => PLAN_LIMITS[id].autopilot.days === AUTOPILOT_MAX_DAYS).map((id) => PLAN_NAMES[id]),
)

/** Plans that get a shorter plan, as "Starter runs produce a 14-day plan". */
const SHORTER_PLANS = PLAN_IDS.filter((id) => PLAN_LIMITS[id].autopilot.days < AUTOPILOT_MAX_DAYS)

/**
 * One sentence to sit next to any "30 days of content" promise, e.g.
 * "Autopilot builds a 30-day plan on Pro and Agency. Starter runs produce a 14-day plan."
 */
export function autopilotPlanLengthNote(): string {
  const shorter = SHORTER_PLANS.map(
    (id) => `${PLAN_NAMES[id]} runs produce a ${PLAN_LIMITS[id].autopilot.days}-day plan.`,
  ).join(" ")
  return `Autopilot builds a ${AUTOPILOT_MAX_DAYS}-day plan on ${AUTOPILOT_FULL_PLANS}.${shorter ? ` ${shorter}` : ""}`
}

/** Short form for tight spots, e.g. "30-day plan on Pro and Agency, 14-day on Starter". */
export function autopilotPlanLengthShort(): string {
  const shorter = SHORTER_PLANS.map((id) => `${PLAN_LIMITS[id].autopilot.days}-day on ${PLAN_NAMES[id]}`).join(", ")
  return `${AUTOPILOT_MAX_DAYS}-day plan on ${AUTOPILOT_FULL_PLANS}${shorter ? `, ${shorter}` : ""}`
}
