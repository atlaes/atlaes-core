import { needsReload } from '@/lib/portal/errors';

const className =
  'self-start text-[13px] font-semibold leading-[1.4] text-[#002691] hover:underline';

/** "Neu laden" under a message that asks for it; nothing otherwise. */
export function ReloadButton({
  message,
  onReload,
}: {
  message: string | null;
  onReload: () => void;
}) {
  return needsReload(message) ? (
    <button type="button" onClick={onReload} className={className}>
      Neu laden
    </button>
  ) : null;
}

/** Under a list that could not be loaded. */
export function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" onClick={onRetry} className={className}>
      Erneut versuchen
    </button>
  );
}
