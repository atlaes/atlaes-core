'use client';

/**
 * Employer name with suggestions from the employer directory
 * (POST /employers/search). It stays a plain text field: whatever is typed
 * counts, a suggestion only fills it in, and without a connection it works
 * as before. A listed employer says nothing about pension entitlement, so
 * only the name is kept, never that it was picked from the list.
 * Same field in the other app: apps/vbl/components/vbl/EmployerInput.tsx.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { apiClient } from '@/lib/api';
import '../eligibility/country-combobox.css';

interface Suggestion {
  id: string;
  name: string;
  city: string | null;
}

interface EmployerInputProps {
  id?: string;
  /** For screen readers, where no <label> points here. */
  label?: string;
  value: string;
  onChange: (name: string) => void;
  className: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}

const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 200;

export function EmployerInput({
  id,
  label,
  value,
  onChange,
  className,
  placeholder,
  disabled = false,
  invalid = false,
  describedBy,
}: EmployerInputProps) {
  const listId = useId() + '-list';
  const [options, setOptions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  // -1: nothing highlighted, so Enter never swaps the typed name.
  const [active, setActive] = useState(-1);
  // What the client is typing; null after a pick, Escape or leaving.
  const [query, setQuery] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const q = query?.trim() ?? '';
    if (q.length < MIN_QUERY_LENGTH) {
      setOpen(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { data } = await apiClient.post<{ employers: Suggestion[] }>(
          '/employers/search',
          { query: q },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        setOptions(data.employers);
        setActive(-1);
        setOpen(data.employers.length > 0);
      } catch {
        // Suggestions are a help only; the name can still be typed.
        if (!controller.signal.aborted) setOpen(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  useEffect(() => {
    if (!open || active < 0) return;
    const list = listRef.current;
    const el = list?.children[active] as HTMLElement | undefined;
    if (!list || !el) return;
    // Scroll the list itself; scrollIntoView would also move the page.
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
    else if (
      el.offsetTop + el.offsetHeight >
      list.scrollTop + list.clientHeight
    )
      list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
  }, [active, open]);

  function close() {
    setQuery(null);
    setOpen(false);
    setActive(-1);
  }

  function choose(option: Suggestion) {
    onChange(option.name);
    close();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, -1));
    } else if (e.key === 'Enter' && options[active]) {
      e.preventDefault();
      choose(options[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  return (
    <div className="gpr-cc-wrap">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && active >= 0 ? `${listId}-${active}` : undefined
        }
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        maxLength={255}
        disabled={disabled}
        className={className}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(e.target.value);
        }}
        onBlur={close}
        onKeyDown={onKeyDown}
      />
      {open ? (
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="Employers"
          className="gpr-cc-list"
        >
          {options.map((option, idx) => (
            <li
              key={option.id}
              id={`${listId}-${idx}`}
              role="option"
              aria-selected={idx === active}
              data-active={idx === active ? 'true' : undefined}
              className="gpr-cc-option gpr-employer-option"
              // mousedown, not click: runs before the input's blur
              onMouseDown={(e) => {
                e.preventDefault();
                choose(option);
              }}
              onMouseMove={() => setActive(idx)}
            >
              {option.name}
              {option.city && !option.name.includes(option.city) ? (
                <span className="gpr-employer-city"> · {option.city}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default EmployerInput;
