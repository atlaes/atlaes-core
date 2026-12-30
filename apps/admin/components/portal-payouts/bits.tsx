'use client';

import { useState, type ReactNode } from 'react';
import { CopyIcon, copyText } from '@/components/portal/ui';

const cx = (...c: (string | false | null | undefined)[]) =>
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

export type SmallChipTone = 'green' | 'warn' | 'blue' | 'gray';

/** Figma "Chip": pill, padding 4/10; 11px in tables, 12px in summaries. */
export function SmallChip({
  tone,
  size = 11,
  children,
}: {
  tone: SmallChipTone;
  size?: 11 | 12;
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2.5 py-1 font-semibold leading-[1.4]',
        size === 11 ? 'text-[11px]' : 'text-[12px]',
        tone === 'green' && 'bg-[#dcecdf] text-[#1f5f31]',
        tone === 'warn' && 'bg-[#fbefc7] text-[#6b4d00]',
        tone === 'blue' && 'bg-[#d7e4f6] text-[#002691]',
        tone === 'gray' && 'bg-[#f1f1f1] text-[#4b4f58]'
      )}
    >
      {children}
    </span>
  );
}

/**
 * Table cell with the Figma "Icon / copy": one click copies the value
 * (for the Sparkasse online-banking mask).
 */
export function CopyCell({
  value,
  copy,
  strong,
  label,
}: {
  value: ReactNode;
  copy: string;
  strong?: boolean;
  label: string;
}) {
  const [done, setDone] = useState<'ok' | 'fail' | null>(null);
  return (
    <button
      type="button"
      title={`${label} kopieren`}
      aria-label={`${label} kopieren: ${copy}`}
      onClick={async () => {
        const ok = await copyText(copy);
        setDone(ok ? 'ok' : 'fail');
        window.setTimeout(() => setDone(null), ok ? 1200 : 4000);
      }}
      className="group flex w-full min-w-0 items-start gap-1 rounded-sm text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5e8cd9]"
    >
      <span className="mt-[2.5px] flex size-3 shrink-0 items-center justify-center">
        {done === 'ok' ? (
          <span className="text-[11px] font-bold leading-none text-[#1f5f31]">
            ✓
          </span>
        ) : (
          <CopyIcon className="group-hover:opacity-70" />
        )}
      </span>
      <span
        className={cx(
          'min-w-0 break-words text-[12px] leading-[1.4] text-[#181818]',
          strong && 'font-semibold'
        )}
      >
        {value}
      </span>
      <span
        aria-live="polite"
        className={done === 'fail' ? 'text-[11px] text-[#b42318]' : 'sr-only'}
      >
        {done === 'ok'
          ? 'Kopiert'
          : done === 'fail'
            ? 'Kopieren fehlgeschlagen. Bitte kopieren Sie den Wert manuell.'
            : ''}
      </span>
    </button>
  );
}
