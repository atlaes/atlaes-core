import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { normalizeAccountCase } from '@/lib/account-api';
import { RequestCard } from './HomePanel';

// The test build needs React in scope; Next.js adds it by itself.
vi.stubGlobal('React', React);

const card = (over: object) => {
  const [task] = normalizeAccountCase({
    anythingToDo: {
      task: {
        id: 'r1',
        title: 'Passport copy',
        text: 'Please upload a clearer copy.',
        button: 'Upload requested documents',
        accepts: 'files',
        documentRole: 'passport',
        ...over,
      },
    },
  }).openTasks;
  return renderToStaticMarkup(React.createElement(RequestCard, { task }));
};

it('a replacement has the words of the handover (v1.2 ch. 03)', () => {
  const html = card({ source: 'review' });
  expect(html).toContain('Action required');
  expect(html).toContain('Passport copy — Replacement requested');
  expect(html).toContain('Upload replacement');
  expect(html).not.toContain('Anything for you to do');
  expect(html).not.toContain('Upload requested documents');
  expect(card({ source: 'review', title: null })).toContain(
    '>Replacement requested<'
  );
});

it('every other request keeps its words, and so does one being checked', () => {
  const html = card({});
  expect(html).toContain('Anything for you to do');
  expect(html).toContain('Upload requested documents');
  expect(html).not.toContain('Replacement');
  const sent = card({ source: 'review', documentsReceivedAt: '2027-01-02' });
  expect(sent).toContain('Anything for you to do');
  expect(sent).not.toContain('Replacement requested');
});
