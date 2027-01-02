/**
 * The questions of the child-raising questionnaire (launch task 89, handover
 * v1.2 ch. 05 "V0800 and V0805 in one account questionnaire"). One list
 * drives the client's page, the corrections of staff, the German text to
 * copy and the PDFs, so all of them hold the same answers. Pure.
 *
 * `de` of a field with a number (`nr`) is the question as printed on the
 * official V0800, "Version 39018 - EGKK 1/2020 - Stand 24.06.2020", and so
 * are the words of its answers, as far as the form has any. Every other `de`
 * (labels of rows and boxes, "nicht bekannt", all of the V0805) is OUR DRAFT
 * and needs approval. All German texts of this feature are in this
 * file; ./official-v0800.ts lists the questions of the form.
 */

/** "I don't know": an answer of its own, never read as "no". */
export const UNKNOWN = 'unknown';
export const UNKNOWN_EN = 'Not known';
export const UNKNOWN_DE = 'nicht bekannt';

export interface Option {
  value: string;
  label: string;
  de: string;
  /** None of the boxes of the official form: staff get no answer to copy. */
  noBox?: true;
}

export interface Field {
  key: string;
  label: string;
  de: string;
  hint?: string;
  /** date: YYYY, YYYY-MM or YYYY-MM-DD, as exactly as the client knows it. */
  type: 'text' | 'long' | 'date' | 'country' | 'choice' | 'list';
  options?: readonly Option[];
  /** One row of a list. */
  fields?: readonly Field[];
  addLabel?: string;
  /** Asked only while all of these hold, in the same section or row. */
  when?: readonly { field: string; is: readonly string[] }[];
  optional?: true;
  /** Offers "I don't know"; choices name it among their options. */
  mayBeUnknown?: true;
  /** Number of the question on the official V0800, for staff: '6.2.1'. */
  nr?: string;
  /** Our own question: the official form has no place for the answer. */
  extra?: true;
  /** Answers once offered: still readable, but the question is open again. */
  was?: readonly Option[];
  /**
   * Not a name or a number, but words in the client's language: staff give
   * the German. So is every 'long' text.
   */
  words?: true;
}

export type SectionKind =
  | 'applicant'
  | 'child'
  | 'residence'
  | 'provision'
  | 'income'
  | 'abroad'
  | 'work'
  | 'insurance'
  | 'refugee'
  | 'resettler'
  | 'nationality'
  | 'service'
  | 'care'
  | 'carers'
  | 'confirmation'
  | 'supplement'
  | 'child_confirmation'
  | 'support';

export interface SectionDef {
  /** Of the official form. */
  part: string;
  title: string;
  de: string;
  intro?: string;
  /** Nearly always "no" throughout: the page offers it for all at once. */
  usuallyNo?: true;
  fields: readonly Field[];
}

const o = (value: string, label: string, de: string): Option => ({
  value,
  label,
  de,
});
const YES_NO = [o('yes', 'Yes', 'ja'), o('no', 'No', 'nein')];
const NOT_SURE = o(UNKNOWN, 'I’m not sure', UNKNOWN_DE);
const DONT_KNOW = o(UNKNOWN, 'I don’t know', UNKNOWN_DE);

const choice = (
  key: string,
  label: string,
  de: string,
  options: readonly Option[],
  more: Partial<Field> = {}
): Field => ({ key, label, de, type: 'choice', options, ...more });
const ask = (key: string, label: string, de: string, hint?: string): Field =>
  choice(key, label, de, [...YES_NO, DONT_KNOW], hint ? { hint } : {});
const text = (
  key: string,
  label: string,
  de: string,
  more: Partial<Field> = {}
): Field => ({ key, label, de, type: 'text', ...more });
const long = (
  key: string,
  label: string,
  de: string,
  more: Partial<Field> = {}
): Field => ({ key, label, de, type: 'long', ...more });
const date = (
  key: string,
  label: string,
  de: string,
  more: Partial<Field> = {}
): Field => ({
  key,
  label,
  de,
  type: 'date',
  ...(more.optional ? {} : { mayBeUnknown: true as const }),
  ...more,
});
const country = (
  key: string,
  label: string,
  de: string,
  more: Partial<Field> = {}
): Field => ({ key, label, de, type: 'country', ...more });
const list = (
  key: string,
  label: string,
  de: string,
  addLabel: string,
  fields: readonly Field[],
  more: Partial<Field> = {}
): Field => ({ key, label, de, type: 'list', addLabel, fields, ...more });

/** As numbered on the official form. */
const num = (nr: string, f: Field): Field => ({ ...f, nr });
const extra = (f: Field): Field => ({ ...f, extra: true });

const yes = (field: string) => ({ when: [{ field, is: ['yes'] }] });
const OPEN = { mayBeUnknown: true as const };
const WORDS = { words: true as const };
const FROM = date('from', 'From', 'von');
const TO = date('to', 'To', 'bis', {
  optional: true,
  ...OPEN,
  hint: 'Leave empty if it has not ended.',
});
const COUNTRY = country('country', 'Country', 'Staat');

const WHO = [
  o('me', 'Me', 'antragstellende Person'),
  o('other_parent', 'The other parent', 'anderer Elternteil'),
];

const COUPLE = [
  WHO[0],
  o('spouse', 'My spouse or civil partner', 'Ehegatte / Lebenspartner'),
];
/** As on the claim (claims.sex). */
export const SEX = [
  o('male', 'Male', 'männlich'),
  o('female', 'Female', 'weiblich'),
  o('none', 'No entry', 'ohne Eintrag'),
  o('diverse', 'Diverse', 'divers'),
];
const ON_A_FARM = { field: 'kind', is: ['farming', 'family_farm'] };
/**
 * 9.1: "deutsch (Die Beantwortung der Frage 9.2 entfällt.)" Somebody who
 * became German can have been a foreigner for a part of the time.
 */
const NOT_ALWAYS_GERMAN = [
  { field: 'then', is: ['naturalised', 'other', UNKNOWN] },
];

/** V0805 § 4.4: the other parent signs, or why not. */
const CONFIRMATION: readonly Field[] = [
  choice(
    'canSign',
    'Can the other parent confirm this with their own signature?',
    'Bestätigung durch den anderen Elternteil',
    [
      o('yes', 'Yes, they can sign the form', 'ja'),
      o('no', 'No, or not now', 'nein'),
    ],
    { hint: 'Your own signature can never replace theirs.' }
  ),
  choice(
    'reason',
    'Why not?',
    'Grund für die fehlende Bestätigung',
    [
      o('later', 'They will confirm it later', 'wird nachgereicht'),
      o('deceased', 'They have died', 'verstorben'),
      o(
        'whereabouts_unknown',
        'I don’t know where they are',
        'Aufenthalt unbekannt'
      ),
      o('other', 'Another reason', 'sonstiger Grund'),
    ],
    { when: [{ field: 'canSign', is: ['no'] }] }
  ),
  long('explanation', 'Please explain briefly', 'Erläuterung', {
    when: [
      { field: 'canSign', is: ['no'] },
      { field: 'reason', is: ['other'] },
    ],
  }),
];

/** V0800 11.3: the same questions, in the words of the official form. */
const CONFIRMATION_DE: Record<string, string> = {
  later:
    'Die Bestätigung des Elternteils, der den Antrag nicht stellt, wird auf einer Kopie dieses Antrags nachgereicht.',
  deceased: 'Der andere Elternteil ist verstorben.',
  whereabouts_unknown:
    'Der Aufenthaltsort des anderen Elternteils ist unbekannt.',
  other: 'Sonstige Gründe',
};
const CONFIRMATION_V0800 = CONFIRMATION.map((f): Field => {
  const official = num('11.3', f);
  if (f.key === 'explanation') return { ...official, de: 'Sonstige Gründe' };
  if (f.key !== 'reason') return official;
  return {
    ...official,
    de: 'Bestätigung des Elternteils, der den Antrag nicht stellt',
    options: f.options!.map((x) => ({ ...x, de: CONFIRMATION_DE[x.value] })),
  };
});

const AT = text('with', 'For whom', 'bei', { ...OPEN, ...WORDS });
/** 10.1 to 10.5: from, to, and what the form asks besides. */
const exception = (
  nr: string,
  key: string,
  label: string,
  de: string,
  hint: string | undefined,
  more: readonly Field[]
): Field[] => [
  num(nr, ask(key, label, de, hint)),
  num(
    nr,
    list(
      `${key}Periods`,
      more.includes(AT) ? 'When, and for whom?' : 'Please tell us more',
      'Zeitraum und Stelle',
      'Add another period',
      [FROM, TO, ...more],
      yes(key)
    )
  ),
];

/** The titles of the official form, by number. */
export const PARTS_DE: Record<string, string> = {
  '1': 'Angaben zur Person',
  '2': 'Angaben zu den Kindern',
  '3': 'Angaben zum Wohnsitz im Beitrittsgebiet während der Erziehungszeiten',
  '4': 'Angaben zu deutschen Versorgungsanwartschaften außerhalb der Rentenversicherung',
  '5': 'Angaben zu einer selbständigen Tätigkeit',
  '6': 'Angaben bei Erziehung außerhalb Deutschlands',
  '7': 'Asylberechtigter / Kontingentflüchtling / heimatloser Ausländer',
  '8': 'Vertriebener / Spätaussiedler',
  '9': 'Angaben zur Staatsangehörigkeit bei Erziehung in Deutschland',
  '10': 'Ausnahmen bei Erziehung in Deutschland',
  '11': 'Angaben zur Kindererziehung',
  '12': 'Angaben zu übereinstimmenden Erklärungen',
  '13': 'Dokumentenzugang',
};
/** Heading of answers that have no place on the official form. OURS. */
export const EXTRA_DE = 'ergänzende Angaben ohne Ziffer';

export const SECTIONS: Record<SectionKind, SectionDef> = {
  applicant: {
    part: '1',
    title: 'About you',
    de: PARTS_DE['1'],
    fields: [
      choice(
        'dataConfirmed',
        'Are the details we have about you correct?',
        'Angaben zur Person geprüft',
        YES_NO
      ),
      long('dataCorrection', 'What is not correct?', 'Korrekturhinweis', {
        when: [{ field: 'dataConfirmed', is: ['no'] }],
        hint: 'We check it and correct your details.',
      }),
      extra(
        choice(
          'role',
          'What are you to the children in this request?',
          'Stellung zu den Kindern',
          [
            o('mother', 'Mother', 'Mutter'),
            o('father', 'Father', 'Vater'),
            o(
              'civil_partner',
              'Registered civil partner of their parent',
              'eingetragene Lebenspartnerin / eingetragener Lebenspartner'
            ),
            o(
              'same_sex_spouse',
              'Same-sex spouse of their parent',
              'gleichgeschlechtliche Ehegattin / gleichgeschlechtlicher Ehegatte'
            ),
            o('other', 'Someone else who raised them', 'andere Person'),
            NOT_SURE,
          ],
          {
            hint: 'Adoptive, step- and foster parents choose mother or father. But if you are married to, or in a registered civil partnership with, a parent of the same sex, choose that answer.',
          }
        )
      ),
      // Left out where the claim holds the answer (conditions.ts).
      choice('sex', 'Your sex', 'Geschlecht', SEX),
      country('birthCountry', 'In which country were you born?', 'Geburtsland'),
      text(
        'otherCitizenships',
        'Other citizenships you have now',
        'Weitere Staatsangehörigkeiten',
        { ...WORDS, optional: true }
      ),
      text(
        'formerCitizenships',
        'Citizenships you had before, and until when',
        'gegebenenfalls frühere Staatsangehörigkeit bis',
        { ...WORDS, optional: true }
      ),
      // Left out for everyone born after that day.
      text(
        'residence1990',
        'Where did you live on 18 May 1990?',
        'Wohnsitz am 18.5.1990 (Ort, Bundesland, Staat)',
        {
          ...OPEN,
          ...WORDS,
          hint: 'The town and the country. If it was in Germany, the federal state too.',
        }
      ),
      // Both left out for an address in Germany.
      text(
        'lastGermanTown',
        'What was the last town in Germany you lived in?',
        'letzter Wohnsitz im Inland (bei Aufenthalt im Ausland), Ort',
        OPEN
      ),
      text(
        'lastGermanState',
        'In which federal state was your last home in Germany?',
        'letzter Wohnsitz im Inland (bei Aufenthalt im Ausland), Bundesland',
        { ...OPEN, ...WORDS, hint: 'For example Bavaria, Hesse or Berlin.' }
      ),
      ask(
        'movedHere',
        'Did you move to Germany from another country?',
        'Zuzug aus dem Ausland?'
      ),
      date(
        'movedToGermany',
        'When did you move to Germany?',
        'Zuzug aus dem Ausland am',
        yes('movedHere')
      ),
      country(
        'movedFrom',
        'From which country?',
        'Zuzug erfolgte aus (Staat)',
        yes('movedHere')
      ),
      text(
        'movedFromPlace',
        'From which town or region there?',
        'Zuzug erfolgte aus (Ort, Gebiet)',
        { ...OPEN, ...yes('movedHere') }
      ),
      text(
        'movedToPlace',
        'To which town in Germany, and in which federal state?',
        'Zuzug erfolgte nach (Ort, Bundesland)',
        { ...OPEN, ...WORDS, ...yes('movedHere') }
      ),
      extra(
        date(
          'leftGermany',
          'When did you move away from Germany?',
          'Wegzug aus Deutschland am',
          {
            optional: true,
            hint: 'The day you moved, not the day your contributions ended. Leave empty if you never left.',
          }
        )
      ),
    ],
  },
  child: {
    part: '2',
    title: 'The child',
    de: PARTS_DE['2'],
    fields: [
      text('firstName', 'First name(s)', 'Vorname des Kindes'),
      text('lastName', 'Family name now', 'Name des Kindes heute'),
      choice(
        'sameName',
        'Did the child have the same family name at birth?',
        'Name des Kindes zur Zeit der Geburt wie heute',
        [...YES_NO, DONT_KNOW],
        {
          hint: 'For an adopted child: the same name right after the adoption.',
        }
      ),
      text(
        'birthLastName',
        'What was the child’s family name at birth?',
        'Name, Vorname des Kindes (zur Zeit der Geburt beziehungsweise bei einem Adoptivkind Name, Vorname nach der Adoption)',
        {
          ...OPEN,
          when: [{ field: 'sameName', is: ['no'] }],
          hint: 'For an adopted child: the family name right after the adoption.',
        }
      ),
      extra(
        text('formerNames', 'Any other earlier family names', 'Frühere Namen', {
          optional: true,
        })
      ),
      date('birthDate', 'Date of birth', 'Geburtsdatum'),
      text('birthPlace', 'Place of birth', 'Geburtsort', OPEN),
      country('birthCountry', 'Country of birth', 'Geburtsstaat'),
      extra(
        text('citizenship', 'Citizenship(s)', 'Staatsangehörigkeit', {
          ...OPEN,
          ...WORDS,
        })
      ),
      choice(
        'relation',
        'What is the child to you?',
        'Ist das Kind ein Stiefkind oder Pflegekind?',
        [
          o('biological', 'My biological child', 'nein, leibliches Kind'),
          o('adopted', 'My adopted child', 'nein, Adoptivkind'),
          o('step', 'My stepchild', 'ja, Stiefkind'),
          o('foster', 'My foster child', 'ja, Pflegekind'),
          NOT_SURE,
        ]
      ),
      date('deathDate', 'If the child has died: when?', 'Sterbedatum', {
        optional: true,
      }),
      ask(
        'sinceBirth',
        'Did you raise this child from birth without a break, up to their 10th birthday?',
        'Haben Sie das Kind von der Geburt an ununterbrochen erzogen (Angabe längstens bis zur Vollendung des 10. Lebensjahres)?',
        'If the child is not 10 yet: from birth until now.'
      ),
      list(
        'raised',
        'When did you raise this child?',
        'Beginn und Ende der Erziehung',
        'Add another period',
        [
          FROM,
          TO,
          country('country', 'Where did you live with the child?', 'Staat'),
        ],
        { when: [{ field: 'sinceBirth', is: ['no', UNKNOWN] }] }
      ),
    ],
  },
  residence: {
    part: '3',
    title: 'Where you lived',
    de: PARTS_DE['3'],
    fields: [
      num(
        '3.1',
        ask(
          'east',
          'While you were raising your children, did you live in eastern Germany?',
          'Hatten Sie während der in Ziffer 2 angegebenen Erziehungszeiten Ihren Wohnsitz im Beitrittsgebiet?',
          'This means the area of the former GDR, with East Berlin.'
        )
      ),
      num(
        '3.1',
        list(
          'eastPeriods',
          'When did you live there?',
          'Wohnsitz im Beitrittsgebiet',
          'Add another period',
          [FROM, TO],
          yes('east')
        )
      ),
      extra(
        list(
          'periods',
          'All places you lived in while you were raising your children',
          'Aufenthaltszeiten in allen Staaten',
          'Add another place',
          [
            FROM,
            TO,
            COUNTRY,
            text('place', 'City or town', 'Ort', { optional: true }),
          ]
        )
      ),
    ],
  },
  provision: {
    part: '4',
    title: 'Other German pension schemes',
    de: PARTS_DE['4'],
    usuallyNo: true,
    fields: [
      num(
        '4.1',
        ask(
          'other',
          'While you were raising your children, did you belong to another German pension scheme instead of the normal German pension insurance?',
          'Haben Sie während der in Ziffer 2 angegebenen Erziehungszeiten einem anderen deutschen Alterssicherungssystem angehört?',
          'For example as a civil servant, as a member of the clergy, or as a doctor in the pension fund for doctors.'
        )
      ),
      num(
        '4.1',
        list(
          'schemes',
          'Which scheme?',
          'Art und Dauer dieser Zeiten',
          'Add another scheme',
          [
            choice('kind', 'Kind of scheme', 'Art', [
              o(
                'civil_service',
                'For civil servants, judges and similar',
                'beamtenrechtliche oder ähnliche Versorgung'
              ),
              o('church', 'Of a church', 'kirchenrechtliche Versorgung'),
              o(
                'profession',
                'Of a profession, such as doctors or pharmacists',
                'berufsständische Versorgung'
              ),
              DONT_KNOW,
            ]),
            FROM,
            TO,
            text('work', 'What was your work?', 'Art der Tätigkeit', WORDS),
            text('provider', 'Name of the scheme', 'Versorgungsträger', OPEN),
            text('address', 'Address of the scheme', 'Anschrift', OPEN),
            text('reference', 'Your number there', 'Aktenzeichen', {
              optional: true,
            }),
          ],
          yes('other')
        )
      ),
      num(
        '4.2',
        ask(
          'drawn',
          'While you were raising your children, did you already receive an old-age pension from such a scheme?',
          'Haben Sie während der in Ziffer 2 angegebenen Erziehungszeiten eine Versorgung nach Erreichen einer Altersgrenze aus einem der in Ziffer 4.1 angegebenen deutschen Alterssicherungssysteme bezogen?'
        )
      ),
      num(
        '4.2',
        list(
          'drawnPeriods',
          'When, and who paid it?',
          'Bezug der Versorgung',
          'Add another pension',
          [
            FROM,
            TO,
            text('provider', 'Who paid it', 'von welcher Stelle', OPEN),
          ],
          yes('drawn')
        )
      ),
      num(
        '4.3',
        ask(
          'settlement',
          'Did you get a settlement, or were you promised a pension, instead of being insured afterwards in the German pension insurance?',
          'Wurde an Stelle einer Nachversicherung in Deutschland eine Abfindung gezahlt beziehungsweise eine Abfindungsrente zugesichert?',
          'This can happen when a civil servant leaves the job: normally the employer then pays the missing contributions to the pension insurance. A refund of your own pension contributions is not meant.'
        )
      ),
      num(
        '4.3',
        list(
          'settlements',
          'When, and who paid it?',
          'Abfindung oder Abfindungsrente',
          'Add another settlement',
          [
            FROM,
            TO,
            text('provider', 'Who paid it', 'von welcher Stelle', OPEN),
            text('reference', 'Reference number', 'Aktenzeichen', OPEN),
          ],
          yes('settlement')
        )
      ),
    ],
  },
  income: {
    part: '5',
    title: 'Self-employment and farming',
    de: PARTS_DE['5'],
    fields: [
      num(
        '5.1',
        ask(
          'selfEmployed',
          'While you were raising your children, were you self-employed or a farmer, or did you work in the business or on the farm of your spouse, partner or a relative?',
          'Waren Sie während der in Ziffer 2 angegebenen Erziehungszeiten als Selbständiger oder Landwirt beziehungsweise im Betrieb Ihres Ehegatten / Lebenspartners einer Eingetragenen Lebenspartnerschaft oder eines Angehörigen tätig?'
        )
      ),
      num(
        '5.2',
        list(
          'activities',
          'Your work',
          'Angaben zur Art und zum Umfang der Tätigkeit',
          'Add another activity',
          [
            num(
              '5.1',
              choice('kind', 'You worked as', 'als', [
                o('self_employed', 'Self-employed', 'Selbständiger'),
                o(
                  'family_business',
                  'Spouse, partner or relative of a self-employed person',
                  'Ehegatte / Lebenspartner / Angehöriger eines Selbständigen'
                ),
                o('farming', 'Farmer', 'Landwirt'),
                o(
                  'family_farm',
                  'Spouse, partner or relative of a farmer',
                  'Ehegatte / Lebenspartner / Angehöriger eines Landwirts'
                ),
              ])
            ),
            FROM,
            TO,
            text('work', 'What was your work?', 'Art der Tätigkeit', WORDS),
            text(
              'income',
              'Average income',
              'durchschnittliches Arbeitseinkommen',
              { ...OPEN, hint: 'If you can, the income for a month.' }
            ),
            text('currency', 'Currency', 'Währung (DM / EUR)', OPEN),
            choice('per', 'Per', 'Zeitraum des Einkommens', [
              o('month', 'Month', 'monatlich'),
              o('year', 'Year', 'jährlich'),
              DONT_KNOW,
            ]),
            text(
              'hours',
              'Hours per week',
              'wöchentliche Arbeitszeit in Stunden',
              OPEN
            ),
            num('5.3', {
              ...ask(
                'farmFund',
                'Was the farm registered with the German pension fund for farmers?',
                'Ist oder war der Betrieb während der in Ziffer 2 angegebenen Erziehungszeiten im Unternehmerverzeichnis der Landwirtschaftlichen Alterskasse eingetragen?',
                'In German: Landwirtschaftliche Alterskasse.'
              ),
              when: [ON_A_FARM],
            }),
            num(
              '5.3',
              date('farmFrom', 'Registered from', 'eingetragen vom', {
                when: [ON_A_FARM, { field: 'farmFund', is: ['yes'] }],
              })
            ),
            num(
              '5.3',
              date('farmTo', 'Registered to', 'eingetragen bis', {
                optional: true,
                ...OPEN,
                hint: 'Leave empty if it has not ended.',
                when: [ON_A_FARM, { field: 'farmFund', is: ['yes'] }],
              })
            ),
          ],
          yes('selfEmployed')
        )
      ),
    ],
  },
  abroad: {
    part: '6.1',
    title: 'Raising children outside Germany',
    de: PARTS_DE['6'],
    fields: [
      num(
        '6.1',
        ask(
          'abroad',
          'Did you raise any of the children outside Germany, even for a time?',
          'Haben Sie innerhalb der in Ziffer 2 angegebenen Erziehungszeiten ein Kind außerhalb Deutschlands erzogen?'
        )
      ),
      num(
        '6.1',
        list(
          'periods',
          'Periods outside Germany',
          'Erziehungszeiten außerhalb Deutschlands',
          'Add another period',
          [
            text('child', 'Which child', 'Kind'),
            country('country', 'Country', 'Staat / Gebiet'),
            FROM,
            TO,
          ],
          yes('abroad')
        )
      ),
    ],
  },
  work: {
    part: '6.2',
    title: 'Work and contributions during the time abroad',
    de: PARTS_DE['6'],
    intro:
      'This is about the time just before you raised a child outside Germany, and the time abroad.',
    fields: [
      num(
        '6.2',
        ask(
          'contributions',
          'Did you or your spouse work outside Germany and still have to pay into the German pension insurance?',
          'Haben Sie oder Ihr Ehegatte / Lebenspartner einer Eingetragenen Lebenspartnerschaft unmittelbar vor oder während der Erziehungszeiten für eine Beschäftigung / Tätigkeit außerhalb Deutschlands Pflichtbeiträge zur deutschen gesetzlichen Rentenversicherung gezahlt?',
          'A registered civil partner counts as a spouse.'
        )
      ),
      num(
        '6.2',
        list(
          'contributionPeriods',
          'Who, and when?',
          'Pflichtbeiträge',
          'Add another period',
          [choice('who', 'Who', 'Person', COUPLE), FROM, TO],
          yes('contributions')
        )
      ),
      // Asked whatever the answer to 6.2 is: see ./official-v0800.ts.
      num(
        '6.2.1',
        ask(
          'germanEmployer',
          'Did you or your spouse also have a contract with an employer in Germany during that time?',
          'Bestanden für Sie oder Ihren Ehegatten / Lebenspartner einer Eingetragenen Lebenspartnerschaft unmittelbar vor oder während der Erziehungszeiten außerhalb Deutschlands außer zu einem Arbeitgeber außerhalb Deutschlands auch vertragliche oder dienstrechtliche Beziehungen zu einem Arbeitgeber / Dienstherrn in Deutschland?',
          'For example a job in Germany that was only paused. Work for the German state counts too.'
        )
      ),
      num(
        '6.2.1',
        list(
          'germanEmployerPeriods',
          'Please tell us more',
          'Beziehungen zu einem Arbeitgeber / Dienstherrn in Deutschland',
          'Add another employer',
          [
            choice('who', 'Who', 'Person', COUPLE),
            FROM,
            TO,
            long(
              'explanation',
              'Which employer, and what was agreed?',
              'kurze Erläuterung'
            ),
          ],
          yes('germanEmployer')
        )
      ),
      extra(
        ask(
          'worked',
          'Did you or the other parent work just before or during the time abroad?',
          'Beschäftigung vor oder während der Auslandszeit'
        )
      ),
      extra(
        list(
          'jobs',
          'Jobs',
          'Beschäftigungen',
          'Add another job',
          [
            choice('who', 'Who', 'Person', WHO),
            text('employer', 'Employer', 'Arbeitgeber', OPEN),
            COUNTRY,
            FROM,
            TO,
          ],
          yes('worked')
        )
      ),
      extra(
        date(
          'myContributionsEnded',
          'When did your German pension contributions end?',
          'Ende der deutschen Beitragszeiten (antragstellende Person)',
          { hint: 'This can be another day than the day you moved away.' }
        )
      ),
      extra(
        date(
          'otherContributionsEnded',
          'When did the other parent’s German pension contributions end?',
          'Ende der deutschen Beitragszeiten (anderer Elternteil)',
          { optional: true, hint: 'Leave empty if they never had any.' }
        )
      ),
    ],
  },
  insurance: {
    part: '6.3',
    title: 'Pension insurance in other countries',
    de: PARTS_DE['6'],
    fields: [
      // Both left out where no child was raised there (conditions.ts).
      num(
        '6.3',
        ask(
          'eu',
          'Before, during or after you raised your children, did you work in Germany, in another EU country, in Iceland, Liechtenstein, Norway or Switzerland, or did you live or have insurance there?',
          'Bei Erziehung außerhalb Deutschlands, aber in der EU / dem EWR beziehungsweise in der Schweiz: Haben Sie vor, während oder nach den Erziehungszeiten eine Beschäftigung / Tätigkeit in Deutschland oder in der EU / dem EWR beziehungsweise in der Schweiz ausgeübt oder dort Versicherungszeiten oder Wohnzeiten erworben?',
          'The form asks this only if you raised a child in one of these countries outside Germany. If you did not, choose “No”.'
        )
      ),
      num(
        '6.3',
        list(
          'euPeriods',
          'When and where?',
          'Beschäftigung, Versicherungszeiten oder Wohnzeiten',
          'Add another period',
          [
            FROM,
            TO,
            COUNTRY,
            text(
              'provider',
              'Name of the insurance',
              'Versicherungsträger',
              OPEN
            ),
            text(
              'reference',
              'Insurance number',
              'Versicherungsnummer / Aktenzeichen',
              OPEN
            ),
          ],
          yes('eu')
        )
      ),
      extra(
        ask(
          'foreign',
          'Did you or the other parent pay into the pension insurance of another country?',
          'Versicherungszeiten in einem anderen Staat',
          'You do not need to repeat what you told us above.'
        )
      ),
      extra(
        list(
          'schemes',
          'Which insurance?',
          'Ausländische Versicherungsträger',
          'Add another insurance',
          [
            choice('who', 'Who', 'Person', WHO),
            COUNTRY,
            text('provider', 'Name of the insurance', 'Träger', OPEN),
            text('reference', 'Insurance number', 'Versicherungsnummer', OPEN),
            FROM,
            TO,
          ],
          yes('foreign')
        )
      ),
    ],
  },
  refugee: {
    part: '7',
    title: 'Refugee status',
    de: PARTS_DE['7'],
    fields: [
      num(
        '7.1',
        choice(
          'recognised',
          'Has Germany recognised you as a person entitled to asylum, as a quota refugee, or as a homeless foreigner?',
          'Sind Sie als Asylberechtigter, Kontingentflüchtling oder heimatloser Ausländer anerkannt?',
          [
            o('yes', 'Yes, as one of these three', 'ja'),
            o('no', 'No', 'nein'),
            {
              ...o(
                'other',
                'Other refugee status',
                'anderer Flüchtlingsstatus'
              ),
              noBox: true,
            },
            DONT_KNOW,
          ],
          {
            hint: 'The names in German: Asylberechtigter (entitled to asylum), Kontingentflüchtling (a refugee whom Germany took in as part of a group), heimatloser Ausländer (displaced by the Second World War). If yes, please have your certificate ready.',
          }
        )
      ),
      extra(
        text(
          'otherStatus',
          'Which status is it?',
          'anderer Flüchtlingsstatus',
          {
            ...OPEN,
            ...WORDS,
            when: [{ field: 'recognised', is: ['other'] }],
            hint: 'As it is written on your residence permit or certificate.',
          }
        )
      ),
    ],
  },
  resettler: {
    part: '8',
    title: 'German resettlers and expellees',
    de: PARTS_DE['8'],
    fields: [
      // 8.1 and 8.1.1 in one question; forms.ts gives staff both answers.
      num(
        '8.1',
        choice(
          'status',
          'Did you come to Germany as an ethnic German resettler or expellee, or as the spouse or descendant of a resettler?',
          'Sind Sie als Vertriebener oder Spätaussiedler beziehungsweise als Ehegatte oder Abkömmling eines Spätaussiedlers anerkannt?',
          [
            o('no', 'No', 'nein'),
            o('recognised', 'Yes, and this was recognised', 'ja'),
            o('refused', 'I applied for it, and it was refused', 'nein'),
            DONT_KNOW,
          ],
          {
            hint: 'In German: Spätaussiedler or Vertriebener. Most of them came from Eastern Europe or the former Soviet Union. If you have a certificate or a refusal, please have it ready.',
          }
        )
      ),
    ],
  },
  nationality: {
    part: '9',
    title: 'Citizenship and residence permits',
    de: PARTS_DE['9'],
    fields: [
      num(
        '9.1',
        choice(
          'then',
          'Which citizenship did you have while you were raising your children in Germany?',
          'Welche Staatsangehörigkeit hatten Sie während der in Ziffer 2 angegebenen Erziehungszeiten in Deutschland?',
          [
            o('german', 'German', 'deutsch'),
            o(
              'naturalised',
              'German, because I became a German citizen',
              'deutsch aufgrund erfolgter Einbürgerung'
            ),
            o('other', 'Another citizenship', 'andere'),
            o(
              'not_in_germany',
              'I did not raise them in Germany',
              'keine Erziehung in Deutschland'
            ),
            DONT_KNOW,
          ]
        )
      ),
      num(
        '9.1',
        text('otherThen', 'Which citizenship?', 'andere', {
          ...WORDS,
          when: [{ field: 'then', is: ['other'] }],
        })
      ),
      extra({
        ...ask(
          'citizenshipChanged',
          'Did your citizenship change while you were raising your children?',
          'Wechsel der Staatsangehörigkeit während der Erziehungszeiten'
        ),
        when: NOT_ALWAYS_GERMAN,
      }),
      extra(
        list(
          'history',
          'Earlier citizenships',
          'Frühere Staatsangehörigkeiten',
          'Add another citizenship',
          [
            text('citizenship', 'Citizenship', 'Staatsangehörigkeit', WORDS),
            FROM,
            TO,
          ],
          {
            when: [
              ...NOT_ALWAYS_GERMAN,
              { field: 'citizenshipChanged', is: ['yes'] },
            ],
          }
        )
      ),
      num(
        '9.2',
        choice(
          'permit',
          'Did you have a German residence permit while you were raising your children in Germany?',
          'Welchen ausländerrechtlichen Status hatten Sie während der in Ziffer 2 angegebenen Erziehungszeiten in Deutschland? Aufenthaltstitel',
          [
            o('yes', 'Yes', 'wurden erteilt'),
            o(
              'not_applied',
              'No, I did not apply for one',
              'wurde nicht beantragt'
            ),
            o(
              'applied',
              'No, I had applied but did not have it yet',
              'wurde beantragt, aber noch nicht erteilt'
            ),
            {
              ...o(
                'was_german',
                'I was already German all that time',
                'entfällt'
              ),
              noBox: true,
            },
            DONT_KNOW,
          ],
          {
            when: NOT_ALWAYS_GERMAN,
            // From before the official form was here.
            was: [o('no', 'No', 'nein')],
            hint: 'If you became German later, we mean the time before that. If you did not need one, for example as an EU citizen, choose “I did not apply for one”.',
          }
        )
      ),
      num(
        '9.2',
        list(
          'permits',
          'Your permits',
          'Aufenthaltstitel',
          'Add another permit',
          [
            text('kind', 'Kind of permit', 'Art', { ...OPEN, ...WORDS }),
            date('issued', 'Issued on', 'erteilt am'),
            date('until', 'Valid until', 'gültig bis', { optional: true }),
          ],
          { when: [...NOT_ALWAYS_GERMAN, { field: 'permit', is: ['yes'] }] }
        )
      ),
    ],
  },
  service: {
    part: '10',
    title: 'Special employment',
    de: PARTS_DE['10'],
    usuallyNo: true,
    intro:
      'This is about the time just before one of the children was born, and the time you raised them in Germany.',
    fields: [
      // Keys from before the official form (international, forces, diplomatic,
      // secondment) had other questions: not used again.
      ...exception(
        '10.1',
        'internationalOrg',
        'Did you work for an international organisation, such as the UN or the EU?',
        'Waren Sie unmittelbar vor der Geburt eines der in Ziffer 2 angegebenen Kinder oder während der angegebenen Erziehungszeiten in Deutschland bei einer überstaatlichen oder zwischenstaatlichen Organisation beschäftigt (zum Beispiel ESA, Europäische Gemeinschaften)?',
        undefined,
        [AT]
      ),
      ...exception(
        '10.2',
        'foreignForces',
        'Did you, or a close family member, belong to or work for the armed forces of another country in Germany?',
        'Waren Sie unmittelbar vor der Geburt eines der in Ziffer 2 angegebenen Kinder oder während der angegebenen Erziehungszeiten in Deutschland Mitglied oder ziviles Gefolge von ausländischen Streitkräften im Sinne des NATO-Truppenstatuts, der sowjetischen Streitkräfte, eine dem zivilen Gefolge gleichgestellte Person, Mitglied der alliierten Behörden und Streitkräfte in Berlin (West) oder Familienangehöriger einer dieser Personenkreise?',
        'For example NATO or Soviet forces, also as a civilian.',
        [AT]
      ),
      ...exception(
        '10.3',
        'foreignMission',
        'Did you, or a close family member, work for the embassy or consulate of another country in Germany?',
        'Waren Sie unmittelbar vor der Geburt eines der in Ziffer 2 angegebenen Kinder oder während der angegebenen Erziehungszeiten in Deutschland Angehöriger des Personals einer ausländischen amtlichen Vertretung (zum Beispiel Botschaft, Konsulat) oder waren Sie Familienangehöriger dieses Personals?',
        undefined,
        [AT]
      ),
      ...exception(
        '10.4',
        'sentToGermany',
        'Did an employer in another country send you to work in Germany, or were you self-employed abroad and worked in Germany only for a limited time?',
        'Waren Sie unmittelbar vor der Geburt eines der in Ziffer 2 angegebenen Kinder oder während der angegebenen Erziehungszeiten in Deutschland von einem Arbeitgeber mit Sitz im Ausland in die Bundesrepublik Deutschland entsandt oder waren Sie im Rahmen Ihrer im Ausland ausgeübten selbständigen Erwerbstätigkeit für eine begrenzte Zeit in Deutschland tätig?',
        undefined,
        [
          text('employer', 'Your employer', 'Arbeitgeber', {
            ...OPEN,
            ...WORDS,
            hint: 'If you were self-employed, write “self-employed”.',
          }),
          text(
            'place',
            'Where in Germany did you work?',
            'Beschäftigungsstelle',
            { ...OPEN, ...WORDS }
          ),
        ]
      ),
      ...exception(
        '10.5',
        'exemption',
        'Did you work in Germany without paying into the German pension insurance, because of a special exemption agreement?',
        'Waren Sie unmittelbar vor der Geburt eines der in Ziffer 2 angegebenen Kinder oder während der in Deutschland angegebenen Erziehungszeiten in der Bundesrepublik Deutschland beschäftigt oder tätig und wurden für diese Beschäftigung oder Tätigkeit aufgrund einer Ausnahmevereinbarung im Sinne des überstaatlichen und zwischenstaatlichen Rechts (Europarecht, Sozialversicherungsabkommen) Pflichtbeiträge zur deutschen Rentenversicherung nicht gezahlt?',
        'Such an agreement is made for one person under EU law or a social security treaty. Usually the employer asks for it.',
        [
          text(
            'issuer',
            'Which office issued the agreement?',
            'Ausnahmevereinbarung wurde ausgestellt von',
            { ...OPEN, ...WORDS }
          ),
          date('issuedOn', 'Issued on', 'ausgestellt am'),
          text('reference', 'Reference number', 'Aktenzeichen', OPEN),
        ]
      ),
    ],
  },
  care: {
    part: '11',
    title: 'Who looked after the children',
    de: PARTS_DE['11'],
    fields: [
      // 11.1 is made from the first two (forms.ts).
      extra(
        choice(
          'arrangement',
          'How did you raise the children listed here?',
          'Art der Erziehung',
          [
            o('sole', 'On my own, all the time', 'alleinige Erziehung'),
            o(
              'joint',
              'Together with the other parent, all the time',
              'gemeinsame Erziehung'
            ),
            o(
              'mixed',
              'Partly on my own, partly together',
              'teils alleinige, teils gemeinsame Erziehung'
            ),
            NOT_SURE,
          ]
        )
      ),
      extra(
        ask(
          'interrupted',
          'Was there a break, for example a time when someone else raised a child, or when a child lived outside Germany, even with you?',
          'Unterbrechung der Erziehung',
          'A time when a court placed a child in a home counts too.'
        )
      ),
      num(
        '11.2',
        choice(
          'otherPrimary',
          'Did the other parent look after the children more than you did?',
          'Hat der andere Elternteil die in Ziffer 2 angegebenen Kinder in den angegebenen Erziehungszeiten überwiegend erzogen?',
          [
            o('no', 'No, never', 'nein'),
            o('partly', 'Yes, for some of the time', 'teilweise'),
            o('mostly', 'Yes, all or most of the time', 'ja'),
            DONT_KNOW,
          ],
          {
            // The question was: "Was there any time when …?"
            was: [{ ...o('yes', 'Yes, at some time', 'ja'), noBox: true }],
            when: [
              { field: 'arrangement', is: ['joint'] },
              { field: 'interrupted', is: ['no', UNKNOWN] },
            ],
          }
        )
      ),
    ],
  },
  carers: {
    part: '12',
    title: 'The other parent and earlier declarations',
    de: PARTS_DE['12'],
    fields: [
      // Left out where a V0805 asks it per child (engine.ts).
      extra(
        list(
          'periods',
          'Who mainly looked after the children, and when?',
          'Überwiegende Erziehung im Zeitverlauf',
          'Add another period',
          [
            FROM,
            TO,
            choice('who', 'Mainly', 'überwiegend', [
              ...WHO,
              o('equal', 'Both equally', 'beide zu gleichen Teilen'),
              DONT_KNOW,
            ]),
          ]
        )
      ),
      num(
        '12.1',
        ask(
          'declared',
          'Did you and the other parent ever tell a German pension office which of you the time should count for?',
          'Haben Sie oder der andere Elternteil für die in Ziffer 2 angegebenen Kinder eine übereinstimmende Erklärung über die Zuordnung der Erziehungszeiten zu einem anderen Elternteil bei einem Rentenversicherungsträger oder einem Versorgungsträger (zum Beispiel Beamter / Richter) abgegeben?',
          'The office that pays the pensions of civil servants or judges counts too.'
        )
      ),
      num(
        '12.1',
        long(
          'declaredDetails',
          'Which office was it, and when?',
          'Name des Rentenversicherungsträgers / Versorgungsträgers',
          yes('declared')
        )
      ),
      extra(
        choice(
          'known',
          'Do you know who the other parent is?',
          'Anderer Elternteil bekannt',
          YES_NO
        )
      ),
      // 11.3 only where the other parent confirms the V0800 (forms.ts).
      ...[
        num(
          '11.3',
          text('name', 'Their first and family name', 'Name, Vorname')
        ),
        num(
          '11.3',
          text(
            'birthName',
            'Their family name at birth, if it was another one',
            'Geburtsname',
            { optional: true }
          )
        ),
        extra(
          text('formerNames', 'Other earlier names', 'Frühere Namen', {
            optional: true,
          })
        ),
        num('11.3', date('birthDate', 'Date of birth', 'Geburtsdatum')),
        num(
          '11.3',
          text(
            'vsnr',
            'German pension insurance number',
            'Versicherungsnummer',
            {
              ...OPEN,
              hint: 'If they never had one, choose “I don’t know”.',
            }
          )
        ),
        extra(text('address', 'Address now', 'Anschrift', OPEN)),
      ].map((f): Field => ({ ...f, ...yes('known') })),
    ],
  },
  confirmation: {
    part: '11.3',
    title: 'The other parent’s confirmation',
    de: PARTS_DE['11'],
    intro:
      'You raised the children together. The pension office asks the other parent to confirm it.',
    fields: CONFIRMATION_V0800,
  },
  supplement: {
    part: 'V0805',
    title: 'More about this child',
    de: 'Ergänzende Angaben zur Erziehung',
    intro: 'The pension office needs one more form for this child (V0805).',
    fields: [
      date(
        'householdFrom',
        'Since when did the child live with you?',
        'Im Haushalt seit'
      ),
      date('householdTo', 'Until when?', 'Im Haushalt bis', {
        optional: true,
        hint: 'Leave empty if the child still lives with you.',
      }),
      ask(
        'interrupted',
        'Did the child live somewhere else in between?',
        'Unterbrechung der Haushaltsgemeinschaft'
      ),
      list(
        'interruptions',
        'When and why?',
        'Unterbrechungen',
        'Add another period',
        [FROM, TO, text('reason', 'Reason', 'Grund', WORDS)],
        yes('interrupted')
      ),
      list(
        'care',
        'Who looked after this child, and when?',
        'Alleinige, gemeinsame und überwiegende Erziehung',
        'Add another period',
        [
          FROM,
          TO,
          choice('who', 'Who looked after the child', 'Erziehung', [
            o('me_alone', 'Me alone', 'allein durch antragstellende Person'),
            o(
              'joint_me',
              'Both of us, mainly me',
              'gemeinsam, überwiegend durch antragstellende Person'
            ),
            o(
              'joint_equal',
              'Both of us equally',
              'gemeinsam, zu gleichen Teilen'
            ),
            o(
              'joint_other',
              'Both of us, mainly the other parent',
              'gemeinsam, überwiegend durch anderen Elternteil'
            ),
            o(
              'other_alone',
              'The other parent alone',
              'allein durch anderen Elternteil'
            ),
            o('someone_else', 'Someone else', 'durch eine andere Person'),
            DONT_KNOW,
          ]),
        ]
      ),
      // Left out for a biological child (engine.ts).
      date(
        'relationSince',
        'Since when has the child been your adopted, step- or foster child?',
        'Beginn des Adoptiv-, Stief- oder Pflegekindschaftsverhältnisses'
      ),
      text(
        'authority',
        'Which court or office arranged it?',
        'Zuständige Stelle (Gericht / Jugendamt)',
        { ...OPEN, ...WORDS }
      ),
      // Left out for the biological or adoptive mother herself.
      choice(
        'motherIsOther',
        'Is the other parent you named the child’s biological or adoptive mother?',
        'Anderer Elternteil ist leibliche Mutter / Adoptivmutter',
        YES_NO
      ),
      ...[
        text(
          'motherName',
          'Name of the child’s biological or adoptive mother',
          'Leibliche Mutter / Adoptivmutter: Name, Vorname',
          OPEN
        ),
        date(
          'motherBirthDate',
          'Her date of birth',
          'Leibliche Mutter / Adoptivmutter: Geburtsdatum'
        ),
        text(
          'motherVsnr',
          'Her German pension insurance number',
          'Leibliche Mutter / Adoptivmutter: Versicherungsnummer',
          OPEN
        ),
      ].map(
        (f): Field => ({ ...f, when: [{ field: 'motherIsOther', is: ['no'] }] })
      ),
    ],
  },
  child_confirmation: {
    part: 'V0805 4.4',
    title: 'The other parent’s confirmation for this child',
    de: 'Bestätigung des anderen Elternteils',
    intro:
      'You raised this child together for a time. The pension office asks the other parent to confirm it.',
    fields: CONFIRMATION,
  },
  support: {
    part: '13',
    title: 'Accessible documents',
    de: PARTS_DE['13'],
    fields: [
      num(
        '13.2',
        choice(
          'needed',
          'Because of a disability, do you need letters of the pension office in a special form?',
          'Aufgrund meiner Behinderung bitte ich darum, mir Dokumente zusätzlich in einer für mich wahrnehmbaren Form zuzusenden',
          YES_NO
        )
      ),
      num(
        '13.2',
        choice(
          'form',
          'Which form do you need?',
          'und zwar',
          [
            o('large_print', 'Large print', 'als Großdruck'),
            o(
              'braille_short',
              'German Braille, short form (Kurzschrift)',
              'in Braille (Kurzschrift)'
            ),
            o(
              'braille_full',
              'German Braille, full form (Vollschrift)',
              'in Braille (Vollschrift)'
            ),
            o(
              'cd',
              'A CD with text files',
              'als CD (Schriftdatei / Textdatei im ".doc"-Format)'
            ),
            o(
              'audio',
              'Audio, on a DAISY CD',
              'als Hörmedium (CD-DAISY Format)'
            ),
          ],
          yes('needed')
        )
      ),
    ],
  },
};

/** 11.1: the form has one list of answers, the client answers two questions. */
export const STATEMENT_111 = {
  label: 'How the children were raised',
  de: 'Wurden die in Ziffer 2 angegebenen Kinder in den angegebenen Erziehungszeiten gemeinsam oder allein, mit oder ohne Unterbrechung erzogen?',
  options: [
    o(
      'joint',
      'Together with the other parent, without a break',
      'Die Erziehung erfolgte ohne Unterbrechung gemeinsam mit dem anderen Elternteil.'
    ),
    o(
      'sole',
      'On my own, without a break',
      'Die Erziehung erfolgte ohne Unterbrechung allein.'
    ),
    o(
      'interrupted',
      'With a break',
      'Die Erziehung erfolgte mit Unterbrechung.'
    ),
    o(
      'mixed',
      'Partly on my own, partly together',
      'Die Erziehung erfolgte teilweise allein und teilweise gemeinsam mit dem anderen Elternteil (zum Beispiel wegen Trennung, Tod des anderen Elternteils).'
    ),
    DONT_KNOW,
  ],
};
/** 8.1.1: part of the client's answer to 8.1. */
export const REFUSED_811 = {
  label: 'Refused as a resettler or expellee',
  de: 'Wurde die Vertriebeneneigenschaft / Spätaussiedlereigenschaft abgelehnt?',
  options: [...YES_NO, DONT_KNOW],
};

/** What staff are told with these answers: papers the form wants, no box. */
export const STAFF_NOTES: readonly {
  section: SectionKind;
  field: string;
  is: string;
  note: string;
  /** The client's own words to add. */
  words?: string;
}[] = [
  {
    section: 'refugee',
    field: 'recognised',
    is: 'yes',
    note: '§ 7.1: the form asks for the certificate of the refugee status.',
  },
  {
    section: 'refugee',
    field: 'recognised',
    is: 'other',
    note: '§ 7.1: no box is proposed, the client names another refugee status',
    words: 'otherStatus',
  },
  {
    section: 'resettler',
    field: 'status',
    is: 'recognised',
    note: '§ 8.1: the form asks for the certificate as a resettler or expellee.',
  },
  {
    section: 'resettler',
    field: 'status',
    is: 'refused',
    note: '§ 8.1.1: the form asks for the refusal or the judgment.',
  },
  {
    section: 'nationality',
    field: 'then',
    is: 'naturalised',
    note: '§ 9.1: the form asks for the certificate of naturalisation.',
  },
  {
    section: 'nationality',
    field: 'permit',
    is: 'yes',
    note: '§ 9.2: the form asks for the residence permits.',
  },
  {
    section: 'nationality',
    field: 'permit',
    is: 'was_german',
    note: '§ 9.2: no box is proposed, the client was already German all that time.',
  },
  {
    section: 'care',
    field: 'otherPrimary',
    is: 'yes',
    note: '§ 11.2: no box is proposed. The client said yes to an earlier question, whether the other parent looked after the children more at any time. Ask if it was for some or for most of the time.',
  },
];

/** What the claim knows: the client confirms it and is not asked again. */
export const KNOWN_FIELDS = [
  ['lastName', 'Family name', 'Name'],
  ['firstName', 'First name(s)', 'Vorname (Rufname)'],
  ['birthName', 'Name at birth', 'Geburtsname'],
  ['formerNames', 'Earlier names', 'frühere Namen'],
  ['sex', 'Sex', 'Geschlecht'],
  ['dateOfBirth', 'Date of birth', 'Geburtsdatum'],
  ['placeOfBirth', 'Place of birth', 'Geburtsort'],
  ['nationality', 'Citizenship', 'Staatsangehörigkeit'],
  ['currentAddressLine1', 'Address', 'Straße, Hausnummer'],
  ['currentAddressLine2', 'Address, second line', 'Adresszusatz'],
  ['currentPostalCode', 'Postal code', 'Postleitzahl'],
  ['currentCity', 'City', 'Wohnort'],
  ['currentCountry', 'Country', 'Land'],
  [
    'germanCity',
    'Last town in Germany',
    'letzter Wohnsitz im Inland (bei Aufenthalt im Ausland), Ort',
  ],
  ['vsnr', 'German pension insurance number', 'Versicherungsnummer'],
] as const;
export type KnownField = (typeof KNOWN_FIELDS)[number][0];

export const EVIDENCE = {
  birth_certificate: 'Birth certificate',
  relation_proof: 'Proof of the adoption, foster care or marriage',
} as const;
export type EvidenceKind = keyof typeof EVIDENCE;

export type FormKind = 'v0800' | 'v0805';
export const FORM_LABELS: Record<FormKind, string> = {
  v0800: 'V0800 form',
  v0805: 'V0805 form',
};
export const FORM_TITLES_DE: Record<FormKind, string> = {
  v0800: 'V0800: Kindererziehungszeiten',
  v0805: 'V0805: Ergänzende Angaben zu einem Kind',
};
export const CHILD_DE = 'Kind';
