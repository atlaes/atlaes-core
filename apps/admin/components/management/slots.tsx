'use client';

import { dayOfMonth } from '@/lib/management-figures-rules';
import { LeadFiguresBlock } from './LeadFiguresBlock';
import { PipelineFiguresBlock } from './PipelineFiguresBlock';
import { RefundFiguresBlock } from './RefundFiguresBlock';
import { RevenueFiguresBlock } from './RevenueFiguresBlock';

/**
 * The figures blocks as the management dashboard places them: one component
 * per slot, with its service and reporting month (YYYY-MM). There are
 * figures for German pension refunds only, so nothing shows for another
 * service.
 */
export interface SlotProps {
  service: 'gpr' | 'company_pension';
  month: string;
}

/** Slot `leads`; keeps its own switch for week, month and quarter. */
export const LeadsSlot = ({ service, month }: SlotProps) =>
  service === 'gpr' ? <LeadFiguresBlock day={dayOfMonth(month)} /> : null;

/** Slot `refunds`; keeps the switch as well. */
export const RefundsSlot = ({ service, month }: SlotProps) =>
  service === 'gpr' ? <RefundFiguresBlock day={dayOfMonth(month)} /> : null;

/** Slot `revenue`: the month's revenue, and the pipeline as of now. */
export const RevenueSlot = ({ service, month }: SlotProps) =>
  service === 'gpr' ? (
    <>
      <RevenueFiguresBlock period="month" day={dayOfMonth(month)} />
      <PipelineFiguresBlock />
    </>
  ) : null;
