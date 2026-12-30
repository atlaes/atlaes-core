import Link from 'next/link';
import { PortalColumn } from '@/components/portal/ui';

/** Without it the firm gets the framework's English page. */
export default function PortalNotFound() {
  return (
    <PortalColumn>
      <h1 className="text-[32px] font-extrabold leading-[1.15] tracking-[-0.32px] text-[#181818]">
        Seite nicht gefunden
      </h1>
      <p className="text-[15px] leading-[1.5] text-[#4b4f58]">
        Diese Seite gibt es im Kanzleiportal nicht.
      </p>
      <Link
        href="/portal"
        className="self-start text-[14px] font-semibold leading-[1.4] text-[#002691] hover:underline"
      >
        ← Zurück zum Postausgang
      </Link>
    </PortalColumn>
  );
}
