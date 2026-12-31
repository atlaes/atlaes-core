'use client';

import { useState } from 'react';
import apiClient from '@/lib/api';
import { STOP_REMINDERS } from '@/content/pages/stop-reminders';

type State = 'idle' | 'sending' | 'done' | 'invalid' | 'failed';

/** A button, not the visit itself: mail programs open links on their own. */
export function StopReminders() {
  const [state, setState] = useState<State>('idle');
  const stop = async () => {
    setState('sending');
    try {
      const token = new URLSearchParams(window.location.search).get('token');
      await apiClient.post('/application-reminders/stop', { token });
      setState('done');
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response
        ?.status;
      setState(status === 404 ? 'invalid' : 'failed');
    }
  };
  if (state === 'done' || state === 'invalid')
    return (
      <p className="mk-p" role="status">
        {STOP_REMINDERS[state]}
      </p>
    );
  return (
    <>
      <button
        type="button"
        className="mk-pill mk-pill-primary mk-pill-lg"
        disabled={state === 'sending'}
        onClick={stop}
      >
        {state === 'sending' ? STOP_REMINDERS.sending : STOP_REMINDERS.button}
      </button>
      {state === 'failed' && (
        <p className="mk-p" role="alert">
          {STOP_REMINDERS.failed}
        </p>
      )}
    </>
  );
}
