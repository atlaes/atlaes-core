import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ClaimStepName } from '@/lib/claims-api';
import { stepsFor } from '@/lib/stores/claims-store';
import {
  abmeldungAnswer,
  identityAuthority,
  identitySubStepDone,
  missingBeforeConfirmation,
  reviewAddress,
  reviewDate,
  signatureAuthorityUpdate,
} from './form-state';

const steps = (...open: ClaimStepName[]) =>
  Object.fromEntries(
    stepsFor('own_refund')
      .slice(0, 8)
      .map((s) => [s, !open.includes(s)])
  ) as Record<ClaimStepName, boolean>;
const form = [{ documentRole: 'certified_id_form' as const }];

describe('leaving the review', () => {
  it('names the certified form when it is missing', () => {
    const missing = missingBeforeConfirmation(
      {
        claimType: 'own_refund',
        completedSteps: steps('identityConfirmationForm'),
      },
      []
    );
    expect(missing).toEqual([
      {
        step: 'identityConfirmationForm',
        text: 'Identity confirmation form: your certified form is not uploaded yet',
      },
    ]);
  });

  it('also when the file was removed after the step was finished', () => {
    const claim = { claimType: 'own_refund' as const, completedSteps: steps() };
    expect(missingBeforeConfirmation(claim, [])).toHaveLength(1);
    expect(missingBeforeConfirmation(claim, form)).toEqual([]);
    // Documents still loading: nothing to complain about yet.
    expect(missingBeforeConfirmation(claim, undefined)).toEqual([]);
  });

  it('lists every unfinished step, in form order', () => {
    expect(
      missingBeforeConfirmation(
        {
          claimType: 'own_refund',
          completedSteps: steps('bankDetails', 'currentAddress'),
        },
        form
      ).map((m) => m.step)
    ).toEqual(['currentAddress', 'bankDetails']);
  });
});

describe('certifying authority', () => {
  it('the identity step starts with the signature step’s answer', () => {
    expect(identityAuthority({ signatureAuthority: 'police' })).toBe('police');
    expect(
      identityAuthority({
        signatureAuthority: 'police',
        idVerificationAuthority: 'embassy',
      })
    ).toBe('embassy');
    expect(identityAuthority(undefined)).toBeNull();
  });

  it('one stored answer, unless the client picked another for the form', () => {
    const both = {
      signatureAuthority: 'embassy',
      idVerificationAuthority: 'embassy',
    };
    expect(signatureAuthorityUpdate({}, 'embassy', [])).toEqual(both);
    expect(
      signatureAuthorityUpdate(
        { signatureAuthority: 'police', idVerificationAuthority: 'police' },
        'embassy',
        []
      )
    ).toEqual(both);
    expect(
      signatureAuthorityUpdate(
        {
          signatureAuthority: 'police',
          idVerificationAuthority: 'notary_public',
        },
        'embassy',
        []
      )
    ).toEqual({ signatureAuthority: 'embassy' });
  });

  it('stays with the certified form once that is uploaded', () => {
    const claim = {
      signatureAuthority: 'police',
      idVerificationAuthority: 'police',
    } as const;
    const only = { signatureAuthority: 'embassy' };
    expect(signatureAuthorityUpdate(claim, 'embassy', form)).toEqual(only);
    // Not known whether it is uploaded.
    expect(signatureAuthorityUpdate(claim, 'embassy', undefined)).toEqual(only);
  });
});

describe('identity form steps', () => {
  it('"Download Form" is ticked by the download, not by going on', () => {
    expect(identitySubStepDone('download', 'upload', false)).toBe(false);
    expect(identitySubStepDone('download', 'download', true)).toBe(true);
    expect(identitySubStepDone('instructions', 'authority', false)).toBe(true);
    expect(identitySubStepDone('upload', 'upload', true)).toBe(false);
  });

  it('the instructions are numbered', () => {
    const css = readFileSync(join(__dirname, '../../app/claims.css'), 'utf8');
    expect(
      /\.claims-instructions-list ol \{[^}]*list-style: decimal/.test(css)
    ).toBe(true);
  });
});

describe('review values', () => {
  it('country by name, code or name stored', () => {
    const at = (country?: string) =>
      reviewAddress({
        addressLine1: '1 Specimen Street',
        city: 'Pune',
        country,
      });
    expect(at('IN')).toBe('1 Specimen Street, Pune, India');
    expect(at('India')).toBe('1 Specimen Street, Pune, India');
    expect(reviewAddress({})).toBe('Not provided');
  });

  it('Abmeldung: the client’s own answer', () => {
    expect(abmeldungAnswer(undefined)).toBe('Not provided yet');
    expect(abmeldungAnswer('uploaded')).toBe('Certificate uploaded');
    expect(abmeldungAnswer('manual')).toBe(
      'Deregistered, but without the certificate'
    );
  });

  it('a date of birth does not move with the time zone', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(reviewDate('1990-05-01')).toBe('May 1, 1990');
    } finally {
      process.env.TZ = tz;
    }
    expect(reviewDate(null)).toBe('Not provided');
  });
});
