/**
 * V0901 for a surviving spouse (type of claim 1.2): the late spouse is the
 * insured person in section 2, the client stands in section 3, and section 9
 * says how the insured person died. Sections 4 to 8, 11 and the place and
 * date are those of the ordinary form.
 *
 * No copy annotated by the law firm exists for it. What nobody told us stays
 * empty, and the pack says so in its warnings.
 */
import { PDFFont, PDFForm, PDFName } from 'pdf-lib';
import { toPdfText } from '../../utils/pdf-text';
import {
  formatDateCompactDe,
  selectButton,
  setTextField,
  tick,
} from './acroform';
import type { V0901Data } from './v0901-form';

/** The insured person and what staff add for section 3. */
export interface SurvivorInsured {
  firstName: string;
  lastName: string;
  birthName?: string | null;
  formerNames?: string | null;
  dateOfBirth: string; // YYYY-MM-DD
  placeOfBirth: string;
  citizenship: string;
  /** Null: the client said "other", which the form words differently. */
  sex: 'male' | 'female' | null;
  dateOfDeath: string; // YYYY-MM-DD
  /** Null: the client does not know it. */
  causeOfDeath: string | null;
  deathFromAccident: boolean;
  /** Section 3 "Familienstand", as staff write it on the form. */
  maritalStatus: string | null;
  /** Section 3.1; null: nobody answered it. */
  otherSurvivors: boolean | null;
  /** Found while the data was read. */
  notes: string[];
}

const INSURED_SEX = { male: 'Männlich', female: 'Weiblich' } as const;
const CLIENT_SEX = {
  male: 'männlich',
  female: 'weiblich',
  none: 'ohne Eintrag',
  diverse: 'divers',
} as const;

const CAUSE = { width: 160, size: 6 } as const;

/** One line of the form, at the smallest size still readable. */
const causeFits = (cause: string, font: PDFFont): boolean =>
  font.widthOfTextAtSize(toPdfText(cause), CAUSE.size) <= CAUSE.width;

/** Off in every widget, whatever was chosen before. */
function untick(form: PDFForm, name: string): void {
  const field = form.getCheckBox(name).acroField;
  field.dict.set(PDFName.of('V'), PDFName.of('Off'));
  for (const w of field.getWidgets())
    w.dict.set(PDFName.of('AS'), PDFName.of('Off'));
}

/**
 * Called after sections 1 and 2 were filled with the client: replaces them
 * and adds 3, 3.1, 9 and the enclosures of 13.
 */
export function fillV0901Survivor(
  form: PDFForm,
  data: V0901Data,
  s: SurvivorInsured,
  font: PDFFont
): void {
  selectButton(
    form,
    'AW_ANTRAGSART_1',
    'Erstattung an Witwen oder Witwer oder hinterbliebene Lebenspartnerinnen oder hinterbliebene Lebenspartner oder Waisen'
  );

  // 2 Insured person: the late spouse. The date they left Germany and the
  // last German address are already there. No current address or phone.
  for (const [field, value] of Object.entries({
    Q_PAF_Vers_Name: s.lastName,
    Q_PAF_Vers_Vorname: s.firstName,
    VERS_NZ_1: '',
    VERS_VORSATZ_1: '',
    VERS_TITEL_1: '',
    Q_PAF_Vers_GebName: s.birthName ?? '',
    X_PAF_Vers_FrNamen: s.formerNames ?? '',
    Q_PAF_Vers_GebDat_trim: formatDateCompactDe(s.dateOfBirth),
    Q_PAF_Vers_Staatsangehörigkeit: s.citizenship,
    Q_PAF_Vers_GebOrt: s.placeOfBirth,
    Q_PAF_Vers_Straße_Postfach: '',
    VERS_ADR_ZS: '',
    Q_PAF_Vers_Ort: '',
    Q_PAF_Vers_Land: '',
    TEL_1: '',
  }))
    setTextField(form, field, value);
  if (s.sex) selectButton(form, 'Q_PAF_Vers_Geschlecht', INSURED_SEX[s.sex]);
  else untick(form, 'Q_PAF_Vers_Geschlecht');

  // 3 Widow or widower: the client.
  for (const [field, value] of Object.entries({
    Q_PAF_Ber_Name_HIRT: data.lastName,
    Q_PAF_Ber_Vorname_HIRT: data.firstName,
    HINT_NZ_1: data.nameAffix ?? '',
    HINT_VORSATZ_1: data.namePrefix ?? '',
    HINT_TITEL_1: data.title ?? '',
    Q_PAF_Ber_GebName_HIRT: data.birthName ?? '',
    Q_PAF_Ber_GebDat_HIRT_trim: formatDateCompactDe(data.dateOfBirth),
    VERS_STAAT_2: data.citizenship,
    HINT_FAMILIENSTAND_1: s.maritalStatus ?? '',
    Q_PAF_Ber_Straße_Postfach_HIRT: data.street,
    HINT_ADR_ZS_1: data.addressExtra ?? '',
    Q_PAF_Ber_PLZ_Ort_HIRT: data.postalCodeCity,
    Q_PAF_Ber_Land_HIRT: data.country,
    HINT_TEL_1: data.phone ?? '',
  }))
    setTextField(form, field, value);
  selectButton(form, 'AW_GESCHLECHT_2', CLIENT_SEX[data.sex]);

  // 3.1 Other survivors; who they are is written by hand.
  if (s.otherSurvivors !== null)
    selectButton(form, 'AW_WEITERE_HINT_1', s.otherSurvivors ? 'ja' : 'nein');

  // 9.1 The death. 9.2 (school or training) is not asked.
  setTextField(
    form,
    'Q_PAF_Vers_TDDT_trim',
    formatDateCompactDe(s.dateOfDeath)
  );
  if (s.causeOfDeath && causeFits(s.causeOfDeath, font))
    setTextField(form, 'VERS_URSACHE_TOD_1', s.causeOfDeath);
  selectButton(form, 'AW_URSACHE_TOD_2', s.deathFromAccident ? 'ja' : 'nein');

  // 13 Death certificate; other documents (the marriage certificate).
  tick(form, 'AW_ANLAGEN_6');
  tick(form, 'AW_ANLAGEN_7');
}

/** What staff and the firm have to look at or complete by hand. */
export function survivorWarnings(
  s: SurvivorInsured,
  font: PDFFont,
  /** `v0901` false: another form takes its place, filled in by hand. */
  opts: { v0901?: boolean } = {}
): string[] {
  if (opts.v0901 === false)
    return s.notes.filter((n) => !n.startsWith('V0901'));
  const out = [...s.notes];
  if (!s.sex)
    out.push(
      'V0901 section 2: the late spouse’s sex was given as “other”; no box is ticked.'
    );
  if (!s.maritalStatus)
    out.push('V0901 section 3: the client’s marital status is empty.');
  if (s.otherSurvivors === null)
    out.push('V0901 section 3.1: other survivors are not answered.');
  else if (s.otherSurvivors)
    out.push(
      'V0901 section 3.1: “ja” is ticked; write the other survivors in by hand.'
    );
  if (!s.causeOfDeath)
    out.push(
      'V0901 section 9.1: the client does not know the cause of death; the field is empty.'
    );
  else if (!causeFits(s.causeOfDeath, font))
    out.push(
      'V0901 section 9.1: the cause of death is too long for the form; the field is empty.'
    );
  out.push(
    'V0901 section 9.2: the late spouse’s school or training dates are not asked; the fields are empty.'
  );
  return out;
}
