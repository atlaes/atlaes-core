'use client';

import { useState, type ReactNode } from 'react';

/** Collapsed line that expands in place (Figma G02 / G03b). */
export function Disclosure({
  id,
  title,
  defaultOpen = false,
  children,
}: {
  id: string;
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="pay-disclosure">
      <button
        type="button"
        className="pay-disclosure-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span>{title}</span>
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <div id={id} className="pay-disclosure-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
