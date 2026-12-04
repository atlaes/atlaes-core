import type { Metadata } from 'next';
import { pageAlternates } from '@/lib/hreflang';
import '@/components/marketing/home/home.css';
import {
  PATH,
  WITHDRAW_HERO,
  WITHDRAW_META,
} from '@/content/pages/withdraw-contract';
import { CoreHero } from '../_core/CoreHero';
import '../_core/core.css';
import './withdraw-contract.css';
import { WithdrawalFlow } from './WithdrawalFlow';

/** Reachable from the footer and the account; kept out of search results. */
export const metadata: Metadata = {
  title: WITHDRAW_META.title,
  description: WITHDRAW_META.description,
  alternates: pageAlternates({ path: PATH }),
  robots: { index: false, follow: true },
};

export default function WithdrawContractRoute() {
  return (
    <article className="mk-withdraw mk-core">
      <CoreHero
        crumbs={WITHDRAW_HERO.crumbs}
        eyebrow={WITHDRAW_HERO.eyebrow}
        title={WITHDRAW_HERO.h1}
        className="mk-wd-hero"
      >
        <p className="mk-core-lead">{WITHDRAW_HERO.lead}</p>
      </CoreHero>

      <section className="mk-hs mk-tone-surface mk-wd-section">
        <div className="mk-container">
          <WithdrawalFlow />
        </div>
      </section>
    </article>
  );
}
