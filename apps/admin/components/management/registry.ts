import type { ComponentType } from 'react';
import type { ManagementService, Scope } from '@/lib/management-api';
import type { BlockPlace } from '@/lib/management-rules';

/**
 * The slots of the management dashboard for figures that other parts of the
 * platform count. To fill one: import its component here and put it in place
 * of `null`. The block gets the chosen service and month and brings its own
 * route, which checks the permission itself. The dashboard writes the title.
 * A slot without a component is not shown.
 */
export interface ManagementBlock {
  key: string;
  title: string;
  place: BlockPlace;
  /** Without it the block is not rendered; the route refuses as well. */
  capability: string;
  /** Services it has figures for. */
  services: ManagementService[];
  component: ComponentType<Scope> | null;
}

export const MANAGEMENT_BLOCKS: ManagementBlock[] = [
  {
    key: 'leads',
    title: 'Leads and sources',
    place: 'leads',
    capability: 'team.view',
    services: ['gpr'],
    component: null,
  },
  {
    key: 'refunds',
    title: 'Refund statistics',
    place: 'leads',
    capability: 'finance.view',
    services: ['gpr'],
    component: null,
  },
  {
    key: 'office-times',
    title: 'Pension offices and complaints',
    place: 'drv',
    capability: 'team.view',
    services: ['gpr'],
    component: null,
  },
  {
    key: 'revenue',
    title: 'Revenue and pipeline',
    place: 'revenue',
    capability: 'finance.view',
    services: ['gpr', 'company_pension'],
    component: null,
  },
];
