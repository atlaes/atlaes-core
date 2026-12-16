'use client';

import { useEffect } from 'react';
import Script from 'next/script';
import { PROVENEXPERT_SEAL, PROVENEXPERT_SEAL_SRC } from '@/lib/third-party';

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

/**
 * ProvenExpert rating seal, floating on the right (marketing pages only).
 * The seal attaches itself to <body>, so it is removed when the visitor
 * leaves the marketing pages (funnel, account) and mounted again on the
 * way back.
 */
export function ProvenExpertSeal() {
  useEffect(() => {
    mountSeal();
    return () => {
      document.querySelectorAll(SEAL_SELECTOR).forEach((el) => el.remove());
    };
  }, []);
  return (
    <Script
      id="provenexpert-seal"
      src={PROVENEXPERT_SEAL_SRC}
      strategy="afterInteractive"
      onReady={mountSeal}
    />
  );
}
