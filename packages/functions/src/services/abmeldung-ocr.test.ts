import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  abmeldungFields,
  extractAbmeldungData,
  isRegistrationText,
  normalizeAbmeldungExtraction,
} from './abmeldung-ocr';

const originalFetch = global.fetch;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const chat = (content: unknown) =>
  json({ choices: [{ message: { content: JSON.stringify(content) } }] });

const OCR_TEXT = [
  'Abmeldebestätigung',
  'Bisherige Wohnung: Bergmannstraße 21, 10961 Berlin',
  'Tag des Auszugs: 30.06.2025',
  'Neue Wohnung: Lagos, Nigeria',
  'Berlin, den 02.07.2025',
].join('\n');

describe('Abmeldung OCR service', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('classifies, then extracts the old address and the move-out date', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral-key');
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ pages: [{ markdown: OCR_TEXT }] }))
      .mockResolvedValueOnce(
        chat({ isDeregistration: true, documentType: 'abmeldebestaetigung' })
      )
      .mockResolvedValueOnce(
        chat({
          streetAddress: 'Bergmannstraße 21',
          postalCode: '10961',
          city: 'Berlin',
          moveOutDate: '30.06.2025',
        })
      );

    const result = await extractAbmeldungData(
      Buffer.from('fake certificate'),
      'abmeldung.pdf',
      'application/pdf'
    );

    expect(result).toEqual({
      success: true,
      data: {
        streetAddress: 'Bergmannstraße 21',
        postalCode: '10961',
        city: 'Berlin',
        moveOutDate: '2025-06-30',
      },
    });
    expect(global.fetch).toHaveBeenCalledTimes(3);
    // The extraction prompt asks for the move-out date, not the issue date.
    const extractBody = JSON.parse(
      (global.fetch as any).mock.calls[2][1].body as string
    );
    expect(extractBody.messages[0].content).toMatch(/Auszugsdatum/);
    expect(extractBody.messages[0].content).toMatch(
      /never the date the certificate was issued/
    );
  });

  it('refuses a file that is not a deregistration certificate', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral-key');
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ pages: [{ markdown: 'PASSPORT ...' }] }))
      .mockResolvedValueOnce(
        chat({ isDeregistration: false, documentType: 'passport' })
      );

    const result = await extractAbmeldungData(
      Buffer.from('x'),
      'passport.jpg',
      'image/jpeg'
    );

    expect(result.success).toBe(false);
    expect(result.reason).toBe('not_deregistration_certificate');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('names a registration certificate, from the text or the answer', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral-key');
    const run = async (markdown: string, answer?: unknown) => {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce(json({ pages: [{ markdown }] }))
        .mockResolvedValueOnce(chat(answer));
      return extractAbmeldungData(Buffer.from('x'), 'a.pdf');
    };
    const refused = {
      success: false,
      reason: 'not_deregistration_certificate',
      registration: true,
      error: expect.stringContaining('registration certificate (Anmeldung)'),
    };
    // Even if the model would call it a deregistration.
    expect(
      await run('Anmeldebestätigung\nTag des Einzugs: 01.02.2015', {
        isDeregistration: true,
      })
    ).toEqual(refused);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(
      await run('Meldebestätigung', {
        isDeregistration: false,
        documentType: 'registration',
      })
    ).toEqual(refused);
  });

  it('does not take a certificate with a move out for a registration', () => {
    expect(isRegistrationText(OCR_TEXT)).toBe(false);
    expect(isRegistrationText('Einzug 01.02.2015, Auszug 30.06.2025')).toBe(
      false
    );
    for (const text of [
      'Meldebescheinigung\nEinzug: 01.01.2019\nFortzug ins Ausland: 31.03.2024',
      'Einzug 01.01.2019, fortgezogen am 31.03.2024',
      'Ab- und Anmeldung',
    ])
      expect(isRegistrationText(text)).toBe(false);
    expect(isRegistrationText('Anmeldung, Einzug 01.02.2015')).toBe(true);
  });

  it('is unsure about a refused paper that speaks of a move out', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'test-mistral-key');
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({ pages: [{ markdown: 'Einzug 2019, Fortzug 31.03.2024' }] })
      )
      .mockResolvedValueOnce(
        chat({ isDeregistration: false, documentType: 'registration' })
      );
    const result = await extractAbmeldungData(Buffer.from('x'), 'a.pdf');
    expect(result).toMatchObject({
      reason: 'not_deregistration_certificate',
      unsure: true,
    });
    expect(result.registration).toBeUndefined();
  });

  it('reports OCR as unavailable without a key, saying nothing about the file', async () => {
    vi.stubEnv('MISTRAL_API_KEY', '');
    const result = await extractAbmeldungData(Buffer.from('x'), 'a.pdf');
    expect(result).toMatchObject({ success: false, reason: 'unavailable' });
  });

  it('drops values that cannot go into the claim as they are', () => {
    expect(
      normalizeAbmeldungExtraction({
        streetAddress: ' Hauptstr. 5 ',
        postalCode: '10 115',
        city: 'Berlin',
        moveOutDate: 'Juni 2025',
      })
    ).toEqual({
      streetAddress: 'Hauptstr. 5',
      postalCode: '10115',
      city: 'Berlin',
      moveOutDate: '',
    });
    expect(
      normalizeAbmeldungExtraction({ postalCode: 'SW1A 1AA', moveOutDate: 7 })
    ).toMatchObject({ postalCode: '', moveOutDate: '' });
  });

  it('reads stored ocrData only when it carries something usable', () => {
    expect(abmeldungFields(null)).toBeNull();
    expect(abmeldungFields({ firstName: 'Alex' })).toBeNull();
    expect(abmeldungFields({ city: 'Köln' })).toMatchObject({ city: 'Köln' });
  });
});
