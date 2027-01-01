'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CopyIcon, copyText } from '@/components/portal/ui';
import { oneLine } from '@/lib/portal/transfers';

export const cx = (...c: (string | false | null | undefined)[]) =>
  c.filter(Boolean).join(' ');

/** Figma page header: H1 · lead (frames 06/07). */
export function PageHead({
  title,
  wide,
  children,
}: {
  title: string;
  /** Lead spans the column (07) instead of 720px (06). */
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={cx('flex w-full flex-col gap-2.5', !wide && 'max-w-[720px]')}
    >
      <h1 className="text-[32px] font-extrabold leading-[1.15] tracking-[-0.01em] text-[#181818]">
        {title}
      </h1>
      {children && (
        <p className="text-[15px] leading-[1.5] text-[#4b4f58]">{children}</p>
      )}
    </div>
  );
}

/** Shared look of the small forms on "Überweisungen". */
export const fieldClass =
  'h-10 rounded-lg border border-[#c6c6c6] bg-white px-3 text-[14px] text-[#181818] focus:border-[#002691] focus:outline-none focus:ring-1 focus:ring-[#002691]';
export const primaryClass =
  'min-h-10 rounded-lg bg-[#002691] px-4 py-2 text-[13px] font-bold leading-[1.3] text-white hover:bg-[#001d70] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] focus-visible:ring-offset-1 disabled:bg-[#c6c6c6]';
export const outlineClass =
  'min-h-10 rounded-lg border border-[#c6c6c6] bg-white px-4 py-2 text-[13px] font-semibold leading-[1.3] text-[#002691] hover:bg-[#f3f6fc] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]';
export const linkClass =
  'rounded-sm text-[13px] font-semibold text-[#002691] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9] disabled:text-[#8c8c8c]';

/**
 * A banking value with its own copy button. `onCopied` only runs when the
 * value really is on the clipboard.
 */
export function CopyValue({
  label,
  copy,
  onCopied,
  children,
}: {
  label: string;
  copy: string;
  onCopied: () => void;
  children: ReactNode;
}) {
  const [done, setDone] = useState<'ok' | 'fail' | null>(null);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <span className="inline">
      {children}
      <button
        type="button"
        title={`${label} kopieren`}
        aria-label={`${label} kopieren`}
        onClick={async () => {
          const ok = await copyText(oneLine(copy));
          setDone(ok ? 'ok' : 'fail');
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(
            () => setDone(null),
            ok ? 1500 : 5000
          );
          if (ok) onCopied();
        }}
        className="ml-1 inline-flex size-6 items-center justify-center rounded align-middle hover:bg-[#d7e4f6] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]"
      >
        {done === 'ok' ? (
          <span
            aria-hidden
            className="text-[13px] font-bold leading-none text-[#1f5f31]"
          >
            ✓
          </span>
        ) : (
          <CopyIcon />
        )}
      </button>
      <span
        aria-live="polite"
        className={
          done === 'fail'
            ? 'block text-[12px] font-normal text-[#b42318]'
            : 'sr-only'
        }
      >
        {done === 'ok'
          ? 'Kopiert'
          : done === 'fail'
            ? 'Kopieren fehlgeschlagen. Bitte kopieren Sie den Wert manuell.'
            : ''}
      </span>
    </span>
  );
}

/**
 * Dialog of the browser: keeps the focus inside, closes with Escape and
 * gives the focus back.
 */
export function Modal({
  title,
  subline,
  wide,
  onClose,
  children,
}: {
  title: string;
  subline?: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (before?.isConnected) before.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={cx(
        'm-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl bg-white p-0 text-left text-[#181818] shadow-xl backdrop:bg-black/30',
        wide ? 'max-w-[1000px]' : 'max-w-[520px]'
      )}
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-[20px] font-bold leading-[1.3]">{title}</h2>
            {subline && (
              <p className="mt-1 break-words text-[14px] leading-[1.4] text-[#4b4f58]">
                {subline}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="flex size-8 shrink-0 items-center justify-center rounded text-[16px] text-[#4b4f58] hover:bg-[#f1f1f1] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
