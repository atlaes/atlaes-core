/** Texts and buttons of the GPR checklist and release in the staff admin. */
import { describe, expect, it } from 'vitest';
import {
  a1002AgeText,
  checkHint,
  checksOpen,
  releaseButton,
  releaseResultText,
  stoppedText,
} from '../../../../apps/admin/lib/review-check-rules';

const day = (iso: string | null) => `[${iso}]`;
const release = {
  released: false,
  releasedAt: null,
  downloadedAt: null,
  firmSubmittedAt: null,
  stoppedAt: null,
  block: null,
  blockMessage: null,
};
const state = {
  releasedByPerson: true,
  status: 'approved' as const,
  packByHand: false,
  release,
};

describe('approval', () => {
  it('is off until every point is in order', () => {
    expect(checksOpen([{ answer: 'ok' }, { answer: null }])).toBe(
      '1 point is not checked yet'
    );
    expect(checksOpen([{ answer: 'not_ok' }, { answer: null }])).toMatch(
      /^1 point is not in order/
    );
    expect(checksOpen([{ answer: 'ok' }])).toBeNull();
  });

  it('says that a file was replaced', () => {
    expect(
      checkHint({ outdated: true, answer: null, noDocument: false } as never)
    ).toMatch(/replaced/);
  });
});

describe('release button', () => {
  it('is there for an approved GPR claim only', () => {
    expect(releaseButton(state)).toMatchObject({
      label: 'Release to the law firm',
      stop: null,
    });
    expect(releaseButton({ ...state, releasedByPerson: false })).toBeNull();
    expect(releaseButton({ ...state, status: 'pending' })).toBeNull();
    expect(releaseButton({ ...state, packByHand: true })).toBeNull();
    expect(
      releaseButton({ ...state, release: { ...release, released: true } })
    ).toBeNull();
    expect(
      releaseButton({
        ...state,
        release: { ...release, released: true, stoppedAt: '2026-12-01' },
      })?.label
    ).toMatch(/again/);
  });

  it('is off with the reason, and asks for a new form when it is too old', () => {
    expect(
      releaseButton({
        ...state,
        release: {
          ...release,
          block: 'file_from',
          blockMessage: 'Invalid release: from March',
        },
      })
    ).toMatchObject({ stop: 'from March' });
    expect(
      releaseButton({
        ...state,
        release: { ...release, block: 'a1002_too_old', blockMessage: 'x' },
      })
    ).toMatchObject({
      label: 'Ask the client for a new A1002',
      stop: null,
      askClient: true,
    });
  });

  it('names the step that ends the stop', () => {
    expect(stoppedText(true)).toMatch(/^Release it again only when/);
    expect(stoppedText(false)).toMatch(/^Approve only when/);
  });

  it('says what happened', () => {
    const r = {
      released: false,
      alreadyReleased: false,
      block: null,
      message: null,
      asked: null,
    };
    expect(releaseResultText({ ...r, released: true }, day)).toMatch(
      /^Released/
    );
    expect(
      releaseResultText({ ...r, asked: { emailed: false, before: null } }, day)
    ).toMatch(/no e-mail went out/);
    expect(
      releaseResultText(
        {
          ...r,
          asked: {
            emailed: false,
            before: { at: '2026-12-30', by: 'a@example.com' },
          },
        },
        day
      )
    ).toBe(
      'The client was already asked for a new A1002 on [2026-12-30] by a@example.com. Nothing was sent now.'
    );
    expect(
      releaseResultText({ ...r, released: true, alreadyReleased: true }, day)
    ).toMatch(/Nothing was changed/);
  });
});

it('says how long the A1002 can be filed', () => {
  const a = {
    certifiedOn: null,
    version: 'x',
    months: 3,
    basis: 'upload' as const,
    date: '2026-11-20',
    validUntil: '2027-02-20',
    tooOld: false,
    tooOldWhenFiled: false,
  };
  expect(a1002AgeText(a, day)).toEqual({
    text: 'No date entered, counted from the upload on [2026-11-20]: can be filed until [2027-02-20].',
    warn: false,
  });
  expect(a1002AgeText({ ...a, tooOld: true }, day).warn).toBe(true);
  expect(a1002AgeText({ ...a, basis: null }, day).warn).toBe(true);
});
