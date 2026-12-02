'use client';

import React from 'react';
import { useEligibility } from '@/contexts/EligibilityContext';
import { PublicQuestion, PublicQuestionnaire } from './PublicQuestionnaire';

type QuestionField = 'stageFinalDisabled' | 'stageFinalMandatoryInsurance';

// Figma 2346-27200 / 2346-27299 — the last screen of the VddB/VddKO check
// ("A few more details about your [VddB/VddKO] insurance"), shown to every
// claimant who passed the contribution checks, on the manual and the upload
// path. Any 'yes' blocks the refund (flows/stage.ts). The copy matches the
// calculator's STAGE_ELIGIBILITY_QUESTIONS verbatim.
const QUESTIONS: PublicQuestion<QuestionField>[] = [
  {
    field: 'stageFinalDisabled',
    question: 'Are you currently occupationally disabled or unable to work?',
    helper: 'This means berufsunfähig or erwerbsunfähig.',
  },
  {
    field: 'stageFinalMandatoryInsurance',
    question:
      'Are you currently doing, or will you start, work that is subject to mandatory insurance with another supplementary pension institution?',
    helper:
      'This means Pflichtversicherung with another Zusatzversorgungseinrichtung like VBL for example.',
  },
];

export const StageFinalQuestions: React.FC = () => {
  const { data } = useEligibility();
  const provider =
    data.pensionProvider === 'VddB' || data.pensionProvider === 'VddKO'
      ? data.pensionProvider
      : 'VddB/VddKO';

  return (
    <PublicQuestionnaire
      title={`A few more details about your ${provider} insurance`}
      subtitle="Please answer these final questions so we can complete your refund check."
      questions={QUESTIONS}
    />
  );
};

export default StageFinalQuestions;
