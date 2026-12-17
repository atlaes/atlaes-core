'use client';

import { useEffect, useState } from 'react';
import apiClient from '@/lib/api';
import {
  getServiceExclusions,
  setServiceExclusions,
  type ServiceExclusion,
} from '@/lib/eligibility-rules';

/**
 * The admin-configured service exclusions (citizenship + residence pairs
 * the eligibility check turns away, GET /api/eligibility-exclusions).
 * Loaded once per page; until then, or if the request fails, the rules
 * use DEFAULT_SERVICE_EXCLUSIONS.
 */

let pending: Promise<ServiceExclusion[]> | null = null;
let loaded = false;

const CODE = /^[A-Z]{2}$/;

export function loadServiceExclusions(): Promise<ServiceExclusion[]> {
  if (!pending) {
    pending = apiClient
      .get('/eligibility-exclusions', { timeout: 4000 })
      .then(({ data }) => {
        const rules: ServiceExclusion[] = Array.isArray(data?.rules)
          ? data.rules.filter(
              (r: ServiceExclusion) =>
                r && CODE.test(r.citizenship) && CODE.test(r.residence)
            )
          : getServiceExclusions();
        setServiceExclusions(rules);
        loaded = true;
        return rules;
      })
      .catch(() => getServiceExclusions());
  }
  return pending;
}

/**
 * Starts the load and re-renders the caller once the list is in, so
 * anything computed from the rules is computed again. Returns whether the
 * configured list has loaded (false = still the defaults).
 */
export function useServiceExclusions(): boolean {
  const [ready, setReady] = useState(loaded);
  useEffect(() => {
    let live = true;
    loadServiceExclusions().finally(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

const counted = new Set<string>();

/** Count one excluded check (anonymous; once per pair per page). */
export function recordServiceExclusion(a: {
  citizenship: string;
  secondCitizenship?: string | null;
  residence: string;
  flow: string;
}): void {
  const key = [a.citizenship, a.secondCitizenship || '', a.residence].join('/');
  if (counted.has(key)) return;
  counted.add(key);
  apiClient
    .post(
      '/eligibility-exclusions/hit',
      JSON.stringify({
        citizenship: a.citizenship,
        secondCitizenship: a.secondCitizenship || null,
        residence: a.residence,
        flow: a.flow,
      }),
      { headers: { 'Content-Type': 'text/plain' } }
    )
    .catch(() => {
      // Counting must never get in the visitor's way.
    });
}
