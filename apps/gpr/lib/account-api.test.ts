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
});
