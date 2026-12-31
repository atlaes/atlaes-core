/**
 * What a correction by staff changed: every question with the answer before
 * and after it, as text. Kept with the version (child_raising_versions), so
 * that it still reads the same when the questions change. Pure.
 */

import { childName, rowsOf, type Answers, type Row } from './engine';
import { shown } from './forms';
import { EVIDENCE, SECTIONS, type Field, type SectionKind } from './questions';

export interface AnswerChange {
  section: string;
  label: string;
  /** Null: there was no answer, or there is none now. */
  from: string | null;
  to: string | null;
}

const said = (f: Field, v: unknown): string | null =>
  typeof v === 'string' && v ? shown(f, v).value : null;

const rowText = (f: Field, row: Row | undefined): string | null =>
  (row &&
    f
      .fields!.flatMap((x) => {
        const v = said(x, row[x.key]);
        return v ? [`${x.label}: ${v}`] : [];
      })
      .join('; ')) ||
  null;

export function changesBetween(
  before: Answers,
  after: Answers
): AnswerChange[] {
  const out: AnswerChange[] = [];
  const add = (
    section: string,
    label: string,
    from: string | null,
    to: string | null
  ) => {
    if (from !== to) out.push({ section, label, from, to });
  };
  const children = [...new Set([...before.children, ...after.children])];
  const nameOf = (key: string) =>
    childName(after.children.includes(key) ? after : before, key);
  // The name of a child that stays is an answer below, not a new child.
  for (const key of children)
    if (before.children.includes(key) !== after.children.includes(key))
      add(
        'Children',
        'Child in this request',
        before.children.includes(key) ? childName(before, key) : null,
        after.children.includes(key) ? childName(after, key) : null
      );

  for (const id of new Set([
    ...Object.keys(before.sections),
    ...Object.keys(after.sections),
  ])) {
    const [kind, childKey] = id.split(':') as [SectionKind, string?];
    const def = SECTIONS[kind];
    if (!def || (childKey && !after.children.includes(childKey))) continue;
    const title = def.title + (childKey ? ` (${nameOf(childKey)})` : '');
    for (const f of def.fields) {
      if (f.type !== 'list') {
        add(
          title,
          f.label,
          said(f, before.sections[id]?.[f.key]),
          said(f, after.sections[id]?.[f.key])
        );
        continue;
      }
      const old = rowsOf(before, id, f.key);
      const now = rowsOf(after, id, f.key);
      for (let i = 0; i < Math.max(old.length, now.length); i++)
        add(
          title,
          `${f.label} (${i + 1})`,
          rowText(f, old[i]),
          rowText(f, now[i])
        );
    }
  }
  for (const key of new Set([
    ...Object.keys(before.noEvidence),
    ...Object.keys(after.noEvidence),
  ])) {
    const [childKey, kind] = key.split(':');
    if (!after.children.includes(childKey)) continue;
    add(
      `Certificates (${nameOf(childKey)})`,
      `${EVIDENCE[kind as keyof typeof EVIDENCE] ?? kind}: why it cannot be sent`,
      before.noEvidence[key] ?? null,
      after.noEvidence[key] ?? null
    );
  }
  return out;
}
