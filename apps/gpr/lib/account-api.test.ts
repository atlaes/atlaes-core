import { describe, expect, it } from 'vitest';
import { normalizeAccountCase } from './account-api';

const task = {
  id: '6f1c2a54-2b0e-4c5f-9a63-0d6f3d7c1a10',
  text: 'Please upload the signature page of your passport.',
  dueDate: '2026-12-28',
  button: 'Upload requested documents',
};

describe('normalizeAccountCase: open customer task', () => {
  it('has no received date before the client uploads', () => {
    const c = normalizeAccountCase({ anythingToDo: { task } });
    expect(c.openCustomerTask).toMatchObject({
      id: task.id,
      button: 'upload_documents',
      receivedAt: null,
    });
  });

  it('carries the upload date, so the account stops asking again', () => {
    const c = normalizeAccountCase({
      anythingToDo: {
        task: { ...task, documentsReceivedAt: '2026-12-18T09:41:07.123Z' },
      },
    });
    expect(c.openCustomerTask?.receivedAt).toBe('2026-12-18');
  });

  it('carries every open request, with what each one takes', () => {
    const c = normalizeAccountCase({
      anythingToDo: {
        task,
        tasks: [
          { ...task, form: { fileName: 'form.pdf', url: null } },
          {
            id: 'b',
            text: 'Where did you work?',
            button: 'Answer',
            accepts: 'text',
            reopenReason: 'The year is missing',
            expectedDate: '2027-01-20',
            answers: [{ text: 'Berlin', at: '2026-12-20T08:00:00Z' }],
          },
          { id: 'c', text: 'Sign', accepts: 'signature', button: 'Upload' },
          { id: 'd', text: 'Record', accepts: 'questions', button: 'Answer' },
          { text: 'no id' },
        ],
      },
    });
    expect(c.openTasks).toMatchObject([
      { id: task.id, accepts: 'files', form: { fileName: 'form.pdf' } },
      {
        id: 'b',
        button: 'answer',
        accepts: 'text',
        reopenReason: 'The year is missing',
        expectedDate: '2027-01-20',
        answers: ['Berlin'],
      },
      { id: 'c', button: 'sign', accepts: 'signature' },
      { id: 'd', button: 'questions', accepts: 'questions' },
    ]);
    expect(c.openCustomerTask?.id).toBe(task.id);
    expect(normalizeAccountCase({}).openTasks).toEqual([]);
  });
});

describe('normalizeAccountCase: a message sent in error', () => {
  it('keeps the message and says when it was found to be wrong', () => {
    const update = { date: '2026-12-20', subject: 'An update', body: 'Text' };
    const { updates } = normalizeAccountCase({
      updates: [{ ...update, sentInErrorOn: '2026-12-31' }, update],
    });
    expect(updates[0]).toMatchObject({
      title: 'An update',
      text: 'Text',
      sentInErrorOn: '2026-12-31',
    });
    expect(updates[1].sentInErrorOn).toBeUndefined();
  });
});

describe('normalizeAccountCase: documents', () => {
  it('shows a file our team shared under the name they gave it', () => {
    const { documents } = normalizeAccountCase({
      documents: [
        {
          id: 'a',
          kind: 'claim',
          role: 'account_file',
          title: 'Copy of your letter',
          fileName: 'scan-1.pdf',
          uploadedAt: '2026-12-31T08:00:00Z',
          url: 'https://api.example.com/api/files/token',
        },
        { id: 'b', kind: 'claim', role: 'passport', fileName: 'p.jpg' },
      ],
    });
    expect(documents.find((d) => d.id === 'a')).toMatchObject({
      group: 'shared',
      name: 'Copy of your letter',
      status: 'Available',
    });
    expect(documents.find((d) => d.id === 'b')?.group).toBe('provided');
  });
});

it('a correction of a document is a replacement; nothing else is', () => {
  const replacement = (over: object) =>
    normalizeAccountCase({ anythingToDo: { task: { ...task, ...over } } })
      .openTasks[0].replacement;
  const asked = { source: 'review', documentRole: 'passport' };
  expect(replacement(asked)).toBe(true);
  expect(replacement({ ...asked, accepts: 'both' })).toBe(true);
  expect(replacement({ ...asked, accepts: 'text' })).toBe(false);
  expect(replacement({ ...asked, documentRole: null })).toBe(false);
  expect(replacement({ documentRole: 'passport' })).toBe(false);
  expect(replacement({})).toBe(false);
});
