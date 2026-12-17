'use client';

import { useEffect } from 'react';
import Script from 'next/script';
import { PROVENEXPERT_SEAL, PROVENEXPERT_SEAL_SRC } from '@/lib/third-party';
import { PROVENEXPERT_CATEGORY, useConsent } from '@/lib/consent';

declare global {
  interface Window {
    provenExpert?: { proSeal: (opts: Record<string, unknown>) => void };
  }
}

const SEAL_SELECTOR = '.pe-pro-seal';

function mountSeal() {
  if (!window.provenExpert || document.querySelector(SEAL_SELECTOR)) return;
  window.provenExpert.proSeal({ ...PROVENEXPERT_SEAL });
}

function removeSeal() {
  document.querySelectorAll(SEAL_SELECTOR).forEach((el) => el.remove());
}

/**
 * ProvenExpert rating seal, floating on the right (marketing pages only).
 * The seal attaches itself to <body>, so it is removed when the visitor
 * leaves the marketing pages (funnel, account) and mounted again on the
 * way back.
 *
 * Third-party script: nothing is loaded from provenexpert.net until the
 * visitor accepts the CookieScript category `functionality`
 * (lib/consent.ts); a withdrawal removes the seal.
 */
export function ProvenExpertSeal() {
  const allowed = useConsent(PROVENEXPERT_CATEGORY);
  useEffect(() => {
    if (!allowed) {
      removeSeal();
      return;
    }
    mountSeal();
    return removeSeal;
  }, [allowed]);
  if (!allowed) return null;
  return (
    <Script
      id="provenexpert-seal"
      src={PROVENEXPERT_SEAL_SRC}
      strategy="afterInteractive"
      onReady={mountSeal}
    />
  );
}
