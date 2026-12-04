'use client';

import EligibilityContainer from '@/components/eligibility/EligibilityContainer';

/**
 * The eligibility flow in calculator mode (GPR_Calculator_Mode_Brief
 * 2026-11-13 v1.1): the same component and rule engine as `/check/3-step`,
 * plus the "Your estimate" screen and an estimate-first result. It replaces
 * the retired jobs calculator (sidebar, assistant box, the two result tiles
 * and the sector field are gone with it).
 */
export function CalculatorEmbed() {
  return <EligibilityContainer flowType="calc" embedded />;
}
