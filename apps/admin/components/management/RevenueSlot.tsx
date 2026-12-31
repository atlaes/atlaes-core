'use client';

import { dayOfMonth } from '@/lib/management-rules';
import { PipelineFiguresBlock } from './PipelineFiguresBlock';
import { RevenueFiguresBlock } from './RevenueFiguresBlock';

/** Slot `revenue`: the revenue of the month, and the pipeline as of now. */
export const RevenueSlot = ({ month }: { month: string }) => (
  <>
    <RevenueFiguresBlock period="month" day={dayOfMonth(month)} />
    <PipelineFiguresBlock />
  </>
);
