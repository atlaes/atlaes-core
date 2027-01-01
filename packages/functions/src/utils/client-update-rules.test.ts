/** Rules of the client update cards; apps/admin has no test runner. */
import { expect, it } from 'vitest';
import {
  keepTyped,
  needsEvidenceCheck,
  newsAnswer,
  newsTick,
  outdatedKey,
  outdatedNote,
  reviewMissing,
  setAsideBecause,
  switchNeedsConfirm,
  templateChoices,
  templateHint,
  offeredRole,
  REVIEWER_ROLES,
} from '../../../../apps/admin/lib/client-update-rules';
import { REVIEWER_ROLES as serverRoles } from '../services/client-updates/senior-review';

it('offers the own template and what the case supports', () => {
  const all = ['M0', 'M1', 'M4', 'M6A'].map((key) => ({ key, title: key }));
  expect(templateChoices(all, ['M1', 'M4'], 'M0').map((t) => t.key)).toEqual([
    'M0',
    'M1',
    'M4',
  ]);
  expect(templateChoices(all, ['M1'], 'M1').map((t) => t.key)).toEqual(['M1']);
});

it('asks before staff text is replaced', () => {
  expect(switchNeedsConfirm({ edited: false }, false)).toBe(false);
  expect(switchNeedsConfirm({ edited: true }, false)).toBe(true);
  expect(switchNeedsConfirm({ edited: false }, true)).toBe(true);
});

it('recognises the check for newer contacts', () => {
  expect(
    needsEvidenceCheck([
      'A contact with the office (2027-01-14) was logged after this draft: check the text, then confirm it',
    ])
  ).toBe(true);
  expect(needsEvidenceCheck(['Invalid link: www.x.de'])).toBe(false);
});

it('offers the two roles of the handover, as the server does (Q21)', () => {
  expect(REVIEWER_ROLES).toEqual(['senior case manager', 'managing director']);
  expect(REVIEWER_ROLES).toEqual(serverRoles);
  expect(offeredRole('managing director')).toBe('managing director');
  // Saved before: not offered any more, so it is chosen again.
  expect(offeredRole('head of customer service')).toBe('');
  expect(offeredRole(null)).toBe('');
});

it('a review needs person, name, role and reason', () => {
  const people = [
    { id: 'a', name: 'Rita Example' },
    { id: 'b', name: null },
  ];
  const form = {
    reviewerId: 'a',
    reviewerRole: 'managing director',
    reviewerName: '',
    reason: 'Waiting for a file',
  };
  expect(reviewMissing(form, people)).toBeNull();
  expect(reviewMissing({ ...form, reviewerId: '' }, people)).toContain('who');
  expect(reviewMissing({ ...form, reviewerId: 'b' }, people)).toContain('name');
  expect(reviewMissing({ ...form, reviewerRole: '' }, people)).toContain(
    'role'
  );
  expect(reviewMissing({ ...form, reason: '' }, people)).toContain('reason');
  expect(reviewMissing({ ...form, reason: '' }, people, false)).toBeNull();
});

it('says why templates are held back', () => {
  expect(templateHint('A decision waits.')).toBe('A decision waits.');
  expect(templateHint(null)).toContain('what is on file');
});

it('keeps what staff typed when the server writes the draft again', () => {
  const t = (body: string) => ({ subject: 's', body });
  expect(keepTyped(t('old'), t('old + mine'), t('new'))).toBe(true);
  expect(keepTyped(t('old'), t('old'), t('new'))).toBe(false);
  // Just saved: the server has the typed text.
  expect(keepTyped(t('old'), t('mine'), t('mine'))).toBe(false);
  expect(keepTyped(t('old'), t('mine'), t('old'))).toBe(false);
});

it('shows why an edited draft is outdated', () => {
  expect(outdatedNote({ variables: { __outdated: 'Money came.' } })).toBe(
    'Money came.'
  );
  expect(outdatedNote({ variables: null })).toBeNull();
});

it('names the reason on screen, and why a draft was set aside', () => {
  const variables = {
    __outdatedKey: 'funds',
    __supersededBecause: 'The refund has arrived.',
  };
  expect(outdatedKey({ variables })).toBe('funds');
  expect(outdatedKey({ variables: null })).toBeNull();
  expect(setAsideBecause({ status: 'superseded', variables })).toBe(
    'The refund has arrived.'
  );
  expect(setAsideBecause({ status: 'open', variables })).toBeNull();
  expect(setAsideBecause({ status: 'superseded', variables: {} })).toBeNull();
});

it('the answer about good news belongs to the text it was given for', () => {
  const tick = newsTick({ news: 'funds', suggested: true }, 'a');
  expect(newsAnswer(tick, 'a')).toEqual({ news: 'funds', told: true });
  expect(newsAnswer(tick, 'b')).toBeNull();
  expect(newsAnswer(newsTick(undefined, 'a'), 'a')).toBeNull();
});
