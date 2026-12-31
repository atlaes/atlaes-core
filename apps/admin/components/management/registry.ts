import type { ComponentType } from 'react';
import type { ManagementService, Scope } from '@/lib/management-api';
import { dayOfMonth, yearUpTo, type BlockPlace } from '@/lib/management-rules';
import { LeadFiguresBlock } from './LeadFiguresBlock';
import { OfficeTimesBlock } from './OfficeTimesBlock';
import { RefundFiguresBlock } from './RefundFiguresBlock';
import { RevenueSlot } from './RevenueSlot';

/**
 * The slots of the management dashboard for figures that other parts of the
 * platform count. To fill one: import its component here and put it in place
 * of `null`. `props` hands the chosen month over in the words of the block.
 * A block brings its own heading and its own route, which checks the
 * permission itself. A slot without a component is not shown.
 */
export interface ManagementBlock {
  key: string;
  title: string;
  place: BlockPlace;
  /** Without it the block is not rendered; the route refuses as well. */
  capability: string;
  /** Services it has figures for. */
  services: ManagementService[];
  component: ComponentType<any> | null;
  props: (scope: Scope) => object;
}

/** Checks that the component takes what `props` gives. */
const slot = <P extends object>(
  block: Omit<ManagementBlock, 'component' | 'props'> & {
    props: (scope: Scope) => P;
    component: ComponentType<P> | null;
  }
): ManagementBlock => block;

/** The block keeps its own switch for week, month and quarter. */
const day = ({ month }: Scope): { day?: string } => ({
  day: dayOfMonth(month),
});

export const MANAGEMENT_BLOCKS: ManagementBlock[] = [
  slot({
    key: 'leads',
    title: 'Leads and sources',
    place: 'leads',
    capability: 'finance.view',
    services: ['gpr'],
    props: day,
    component: LeadFiguresBlock,
  }),
  slot({
    key: 'refunds',
    title: 'Refund statistics',
    place: 'leads',
    capability: 'finance.view',
    services: ['gpr'],
    props: day,
    component: RefundFiguresBlock,
  }),
  slot({
    key: 'office-times',
    title: 'Pension offices and complaints',
    place: 'drv',
    capability: 'team.view',
    services: ['gpr'],
    props: ({ month }) => ({ period: yearUpTo(month) }),
    component: OfficeTimesBlock,
  }),
  slot({
    key: 'revenue',
    title: 'Revenue and pipeline',
    place: 'revenue',
    capability: 'finance.view',
    services: ['gpr'],
    props: ({ month }) => ({ month }),
    component: RevenueSlot,
  }),
];
