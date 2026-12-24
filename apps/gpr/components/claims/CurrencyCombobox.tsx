'use client';

/**
 * Searchable currency select for the payout fields (claim step and payout
 * release). It replaces an `<input list>` + `<datalist>`: on phones the
 * native list filtered against the filled-in label and showed nothing, so
 * the currency could only be changed by clearing it and typing the code
 * (tester run 21 Dec 2026, 9.1 / 5.11).
 *
 * Tapping opens the whole list and selects the text, so typing replaces it.
 * Typing filters by code or by any word of the name ("austr" → AUD). The
 * value is a currency code; a typed text that resolves exactly (code,
 * label or name) is accepted on blur, anything else leaves it empty.
 * Styles: country-combobox.css (`gpr-cc-*`), shared with CountryCombobox.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { CURRENCY_CODES, currencyLabel } from './steps/currency-list';
import '../eligibility/country-combobox.css';

/** Codes whose code or name words start with the query, codes first. */
export function searchCurrencies(query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...CURRENCY_CODES];
  const byCode = CURRENCY_CODES.filter((c) => c.toLowerCase().startsWith(q));
  const byName = CURRENCY_CODES.filter(
    (c) =>
      byCode.indexOf(c) < 0 &&
      (currencyLabel(c)
        .toLowerCase()
        .includes(' ' + q) ||
        currencyLabel(c).toLowerCase() === q)
  );
  return byCode.concat(byName);
}

/** "aud", "AUD · Australian dollar" or "australian dollar" → "AUD". */
export function resolveCurrency(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  return (
    CURRENCY_CODES.find((c) => {
      const label = currencyLabel(c).toLowerCase();
      return c.toLowerCase() === t || label === t || label.slice(6) === t;
    }) ?? null
  );
}

export interface CurrencyComboboxProps {
  id: string;
  /** A currency code, or '' for none. */
  value: string;
  onChange: (code: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  placeholder?: string;
  inputClassName: string;
  describedBy?: string;
}

export function CurrencyCombobox({
  id,
  value,
  onChange,
  invalid = false,
  disabled = false,
  placeholder = 'Search for a currency',
  inputClassName,
  describedBy,
}: CurrencyComboboxProps) {
  const listId = useId() + '-list';
  const label = (c: string) => (c ? currencyLabel(c) : '');
  const [text, setText] = useState(label(value));
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const fromPointer = useRef(false);

  useEffect(() => {
    setText(value ? currencyLabel(value) : '');
  }, [value]);

  const options = useMemo(() => searchCurrencies(query), [query]);

  // Scroll the list itself; scrollIntoView would also move the page.
  useEffect(() => {
    const list = listRef.current;
    if (!open || !list) return;
    if (fromPointer.current) {
      fromPointer.current = false;
      return;
    }
    const el = list.querySelector<HTMLElement>('[data-active="true"]');
    if (!el) return;
    const lr = list.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    if (er.top < lr.top) list.scrollTop -= lr.top - er.top;
    else if (er.bottom > lr.bottom) list.scrollTop += er.bottom - lr.bottom;
  }, [active, open, query]);

  function choose(code: string) {
    if (code !== value) onChange(code);
    setText(currencyLabel(code));
    setQuery('');
    setOpen(false);
  }

  function commitTyped() {
    const hit = resolveCurrency(text);
    if (hit) choose(hit);
    else {
      if (text.trim() === '' || text !== label(value)) {
        if (value) onChange('');
        if (text.trim() === '') setText('');
      }
      setQuery('');
      setOpen(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      if (open && options[active]) {
        e.preventDefault();
        choose(options[active]);
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      setText(label(value));
      setQuery('');
      setOpen(false);
    }
  }

  const activeCode = open ? options[active] : undefined;

  return (
    <div className="gpr-cc-wrap">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          activeCode ? `${listId}-${activeCode}` : undefined
        }
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        className={`${inputClassName} gpr-cc-input gpr-cc-select`}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={(e) => {
          // The whole list, not only the current currency; typing
          // replaces the selected text.
          e.currentTarget.select();
          setQuery('');
          setActive(Math.max(options.indexOf(value), 0));
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={commitTyped}
        onKeyDown={onKeyDown}
      />
      {open ? (
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="Currencies"
          className="gpr-cc-list"
        >
          {options.length === 0 ? (
            <li className="gpr-cc-empty" role="presentation">
              No currency found
            </li>
          ) : (
            options.map((code, idx) => (
              <li
                key={code}
                id={`${listId}-${code}`}
                role="option"
                aria-selected={code === value}
                data-active={idx === active ? 'true' : undefined}
                className="gpr-cc-option"
                // mousedown, not click: runs before the input's blur
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(code);
                }}
                onMouseEnter={() => {
                  if (idx === active) return;
                  fromPointer.current = true;
                  setActive(idx);
                }}
              >
                {currencyLabel(code)}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

export default CurrencyCombobox;
