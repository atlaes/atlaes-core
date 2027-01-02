'use client';

import { useEffect, useState, type ReactNode } from 'react';

/**
 * One question: the H3 carries the anchor and holds the toggle button, the
 * answer follows it. The answer is in the server HTML whether the row is
 * open or closed; without script every answer is shown (see page.tsx). A
 * link to the question's anchor opens it.
 */
export function FaqToggle({
  id,
  question,
  defaultOpen = false,
  children,
}: {
  id: string;
  question: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    const openIfTarget = () => {
      if (window.location.hash === '#' + id) setOpen(true);
    };
    openIfTarget();
    window.addEventListener('hashchange', openIfTarget);
    return () => window.removeEventListener('hashchange', openIfTarget);
  }, [id]);

  return (
    <div className="mk-faqs-item" data-open={open}>
      <h3 id={id} className="mk-faqs-h3">
        <button
          type="button"
          className="mk-faq-q mk-faqs-toggle"
          aria-expanded={open}
          aria-controls={id + '-answer'}
          onClick={() => setOpen(!open)}
        >
          {question}
        </button>
      </h3>
      <div id={id + '-answer'} className="mk-faqs-answer" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
