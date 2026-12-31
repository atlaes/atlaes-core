/**
 * The questions of the child-raising questionnaire (launch task 89, handover
 * v1.2 ch. 05 "V0800 and V0805 in one account questionnaire"). One list
 * drives the client's page, the corrections of staff, the German text to
 * copy and the PDFs, so all of them hold the same answers. Pure.
 *
 * `de` is OUR DRAFT of the German wording, made from the handover and not
 * from the official forms; it needs approval. All German texts of this
 * feature are in this file.
 */

/** "I don't know": an answer of its own, never read as "no". */
export const UNKNOWN = 'unknown';
export const UNKNOWN_EN = 'Not known';
export const UNKNOWN_DE = 'nicht bekannt';

export interface Option {
  value: string;
  label: string;
  de: string;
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

const yes = (field: string) => ({ when: [{ field, is: ['yes'] }] });
const OPEN = { mayBeUnknown: true as const };
const WORDS = { words: true as const };
const FROM = date('from', 'From', 'von');
const TO = date('to', 'To', 'bis', {
  optional: true,
  hint: 'Leave empty if it has not ended.',
});
const COUNTRY = country('country', 'Country', 'Staat');

const WHO = [
  o('me', 'Me', 'antragstellende Person'),
  o('other_parent', 'The other parent', 'anderer Elternteil'),
];

/** V0800 § 11.3 and V0805 § 4.4: the other parent signs, or why not. */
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

const SPECIAL_WORK = [
  [
    'international',
    'Work for an international organisation, such as the UN or the EU',
    'Beschäftigung bei einer internationalen Organisation',
  ],
  [
    'forces',
    'Service in, or work for, the armed forces of a country',
    'Tätigkeit bei Streitkräften',
  ],
  [
    'diplomatic',
    'Work in a diplomatic or consular service',
    'Tätigkeit im diplomatischen oder konsularischen Dienst',
  ],
  [
    'secondment',
    'A secondment: sent by an employer to work in another country',
    'Entsendung durch den Arbeitgeber',
  ],
] as const;

export const SECTIONS: Record<SectionKind, SectionDef> = {
  applicant: {
    part: '1',
    title: 'About you',
    de: 'Angaben zur antragstellenden Person',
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
          hint: 'Adoptive, step- and foster parents choose mother or father.',
        }
      ),
      text(
        'otherCitizenships',
        'Other citizenships you have now',
        'Weitere Staatsangehörigkeiten',
        { ...WORDS, optional: true }
      ),
      date('movedToGermany', 'When did you move to Germany?', 'Zuzug am', {
        hint: 'If you were born in Germany, enter your date of birth.',
      }),
      country('movedFrom', 'From which country?', 'Zuzug aus', {
        optional: true,
      }),
      date(
        'leftGermany',
        'When did you move away from Germany?',
        'Wegzug aus Deutschland am',
        {
          optional: true,
          hint: 'The day you moved, not the day your contributions ended. Leave empty if you never left.',
        }
      ),
    ],
  },
  child: {
    part: '2',
    title: 'The child',
    de: 'Angaben zum Kind',
    fields: [
      text('firstName', 'First name(s)', 'Vorname(n)'),
      text('lastName', 'Family name now', 'Name'),
      text(
        'formerNames',
        'Earlier family names, such as the name at birth',
        'Frühere Namen / Geburtsname',
        { optional: true }
      ),
      date('birthDate', 'Date of birth', 'Geburtsdatum'),
      text('birthPlace', 'Place of birth', 'Geburtsort', OPEN),
      country('birthCountry', 'Country of birth', 'Geburtsland'),
      text('citizenship', 'Citizenship(s)', 'Staatsangehörigkeit', {
        ...OPEN,
        ...WORDS,
      }),
      choice('relation', 'What is the child to you?', 'Kindschaftsverhältnis', [
        o('biological', 'My biological child', 'leibliches Kind'),
        o('adopted', 'My adopted child', 'Adoptivkind'),
        o('step', 'My stepchild', 'Stiefkind'),
        o('foster', 'My foster child', 'Pflegekind'),
        NOT_SURE,
      ]),
      date('deathDate', 'If the child has died: when?', 'Verstorben am', {
        optional: true,
      }),
      list(
        'raised',
        'When did you raise this child?',
        'Erziehungszeiten',
        'Add another period',
        [
          FROM,
          TO,
          country('country', 'Where did you live with the child?', 'Staat'),
        ]
      ),
    ],
  },
  residence: {
    part: '3',
    title: 'Where you lived',
    de: 'Wohnsitz und gewöhnlicher Aufenthalt',
    intro: 'All countries you lived in while you were raising your children.',
    fields: [
      list(
        'periods',
        'Places you lived',
        'Aufenthaltszeiten',
        'Add another place',
        [
          FROM,
          TO,
          COUNTRY,
          text('place', 'City or town', 'Ort', { optional: true }),
        ]
      ),
    ],
  },
  provision: {
    part: '4',
    title: 'Other pension schemes',
    de: 'Anderweitige Versorgung',
    fields: [
      ask(
        'other',
        'While you were raising your children, were you covered by a pension scheme other than the German statutory pension insurance?',
        'Anderweitige Versorgung oder Versorgungsanwartschaft',
        'For example as a civil servant, or in the pension fund of a profession such as doctors or lawyers.'
      ),
      list(
        'schemes',
        'Which ones?',
        'Versorgungsträger',
        'Add another scheme',
        [
          text('provider', 'Name of the scheme', 'Träger'),
          text('reference', 'Your number there', 'Aktenzeichen', OPEN),
          FROM,
          TO,
        ],
        yes('other')
      ),
    ],
  },
  income: {
    part: '5',
    title: 'Pension and self-employment',
    de: 'Rentenbezug, selbständige Tätigkeit und Landwirtschaft',
    fields: [
      ask('pension', 'Do you receive a pension?', 'Rentenbezug'),
      list(
        'pensions',
        'Which pension?',
        'Rente',
        'Add another pension',
        [
          text('provider', 'Who pays it', 'Leistungsträger'),
          text('reference', 'Reference number', 'Aktenzeichen', OPEN),
          date('since', 'Since when', 'seit'),
        ],
        yes('pension')
      ),
      ask(
        'selfEmployed',
        'While you were raising your children, were you self-employed or did you run a farm?',
        'Selbständige Tätigkeit oder Landwirtschaft'
      ),
      list(
        'activities',
        'Your work',
        'Tätigkeiten',
        'Add another activity',
        [
          choice('kind', 'Kind of work', 'Art', [
            o('self_employed', 'Self-employed', 'selbständig'),
            o('farming', 'Farming', 'Landwirtschaft'),
          ]),
          FROM,
          TO,
          text('income', 'Income', 'Einkommen', OPEN),
          text('currency', 'Currency', 'Währung', OPEN),
          choice('per', 'Per', 'Zeitraum des Einkommens', [
            o('month', 'Month', 'monatlich'),
            o('year', 'Year', 'jährlich'),
            DONT_KNOW,
          ]),
          text('hours', 'Hours per week', 'Stunden pro Woche', OPEN),
        ],
        yes('selfEmployed')
      ),
    ],
  },
  abroad: {
    part: '6',
    title: 'Raising children outside Germany',
    de: 'Erziehung im Ausland',
    fields: [
      ask(
        'abroad',
        'Did you raise any of the children outside Germany, even for a time?',
        'Erziehung im Ausland'
      ),
      list(
        'periods',
        'Periods outside Germany',
        'Zeiten im Ausland',
        'Add another period',
        [text('child', 'Which child', 'Kind'), COUNTRY, FROM, TO],
        yes('abroad')
      ),
    ],
  },
  work: {
    part: '7',
    title: 'Work and contributions during the time abroad',
    de: 'Beschäftigung und Beitragszeiten während der Auslandszeit',
    fields: [
      ask(
        'worked',
        'Did you or the other parent work just before or during the time abroad?',
        'Beschäftigung vor oder während der Auslandszeit'
      ),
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
      ),
      date(
        'myContributionsEnded',
        'When did your German pension contributions end?',
        'Ende der deutschen Beitragszeiten (antragstellende Person)',
        { hint: 'This can be another day than the day you moved away.' }
      ),
      date(
        'otherContributionsEnded',
        'When did the other parent’s German pension contributions end?',
        'Ende der deutschen Beitragszeiten (anderer Elternteil)',
        { optional: true, hint: 'Leave empty if they never had any.' }
      ),
    ],
  },
  insurance: {
    part: '8',
    title: 'Pension insurance in other countries',
    de: 'Ausländische Versicherung und besonderer Status',
    fields: [
      ask(
        'foreign',
        'Did you or the other parent pay into the pension insurance of another country?',
        'Versicherungszeiten in einem anderen Staat'
      ),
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
      ),
      ask(
        'special',
        'Did one of you have a special status then, for example as a civil servant?',
        'Besonderer Status'
      ),
      long(
        'specialDetails',
        'Who, which status and when?',
        'Angaben zum besonderen Status',
        yes('special')
      ),
    ],
  },
  nationality: {
    part: '9',
    title: 'Citizenship and residence permits',
    de: 'Staatsangehörigkeit und Aufenthaltstitel',
    fields: [
      ask(
        'changed',
        'Did you have another citizenship while you were raising your children?',
        'Frühere Staatsangehörigkeit'
      ),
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
        yes('changed')
      ),
      ask(
        'permit',
        'Did you have a German residence permit?',
        'Aufenthaltstitel vorhanden'
      ),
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
        yes('permit')
      ),
    ],
  },
  service: {
    part: '10',
    title: 'Special employment',
    de: 'Besondere Beschäftigungen',
    intro: 'While you were raising your children, for you or the other parent.',
    fields: SPECIAL_WORK.flatMap(([key, label, de]) => [
      ask(key, label, de),
      long(
        `${key}Details`,
        'Who, for whom and when?',
        `Angaben: ${de}`,
        yes(key)
      ),
    ]),
  },
  care: {
    part: '11',
    title: 'Who looked after the children',
    de: 'Alleinige oder gemeinsame Erziehung',
    fields: [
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
      ),
      ask(
        'interrupted',
        'Was there any time when you did not raise a child yourself?',
        'Unterbrechung der Erziehung'
      ),
      {
        ...ask(
          'otherPrimary',
          'Was there any time when the other parent looked after the children more than you did?',
          'Überwiegende Erziehung durch den anderen Elternteil'
        ),
        when: [
          { field: 'arrangement', is: ['joint'] },
          { field: 'interrupted', is: ['no', UNKNOWN] },
        ],
      },
    ],
  },
  carers: {
    part: '12',
    title: 'The other parent and earlier declarations',
    de: 'Anderer Elternteil und frühere Erklärungen',
    fields: [
      // Left out where a V0805 asks it per child (engine.ts).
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
      ),
      ask(
        'declared',
        'Did you and the other parent ever tell the German pension insurance which of you the time should count for?',
        'Frühere Erklärung über die Zuordnung'
      ),
      long(
        'declaredDetails',
        'When, and to which office?',
        'Datum und Stelle der Erklärung',
        yes('declared')
      ),
      choice(
        'known',
        'Do you know who the other parent is?',
        'Anderer Elternteil bekannt',
        YES_NO
      ),
      ...[
        text('name', 'Their first and family name', 'Name, Vorname'),
        text('formerNames', 'Earlier names', 'Frühere Namen', {
          optional: true,
        }),
        date('birthDate', 'Date of birth', 'Geburtsdatum'),
        text('vsnr', 'German pension insurance number', 'Versicherungsnummer', {
          ...OPEN,
          hint: 'If they never had one, choose “I don’t know”.',
        }),
        text('address', 'Address now', 'Anschrift', OPEN),
      ].map((f): Field => ({ ...f, ...yes('known') })),
    ],
  },
  confirmation: {
    part: '11.3',
    title: 'The other parent’s confirmation',
    de: 'Bestätigung des anderen Elternteils',
    intro:
      'You raised the children together. The pension office asks the other parent to confirm it.',
    fields: CONFIRMATION,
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
    de: 'Barrierefreie Dokumente',
    fields: [
      choice(
        'needed',
        'Because of a disability, do you need letters of the pension office in a special form?',
        'Dokumente in barrierefreier Form gewünscht',
        YES_NO
      ),
      text(
        'details',
        'Which form, for example large print or audio?',
        'Gewünschte Form',
        { ...WORDS, ...yes('needed') }
      ),
    ],
  },
};

/** What the claim knows: the client confirms it and is not asked again. */
export const KNOWN_FIELDS = [
  ['lastName', 'Family name', 'Name'],
  ['firstName', 'First name(s)', 'Vorname(n)'],
  ['birthName', 'Name at birth', 'Geburtsname'],
  ['formerNames', 'Earlier names', 'Frühere Namen'],
  ['dateOfBirth', 'Date of birth', 'Geburtsdatum'],
  ['placeOfBirth', 'Place of birth', 'Geburtsort'],
  ['nationality', 'Citizenship', 'Staatsangehörigkeit'],
  ['currentAddressLine1', 'Address', 'Straße, Hausnummer'],
  ['currentAddressLine2', 'Address, second line', 'Adresszusatz'],
  ['currentPostalCode', 'Postal code', 'Postleitzahl'],
  ['currentCity', 'City', 'Ort'],
  ['currentCountry', 'Country', 'Staat'],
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
