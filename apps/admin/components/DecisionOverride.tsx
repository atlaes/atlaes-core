import { ManagerOnly } from '@/components/ManagerOnly';
import { Field, inputClass } from '@/components/ui';

/** Shortest reason the backend accepts. */
export const OVERRIDE_REASON_MIN = 5;

/**
 * "This is a refund decision after all": overrules the block on a document
 * that does not read as a decision. Separate from the ordinary confirmation
 * and only with a written reason, which stays on the timeline.
 */
export function DecisionOverride({
  id,
  open,
  reason,
  onOpen,
  onReason,
}: {
  id: string;
  open: boolean;
  reason: string;
  onOpen: (open: boolean) => void;
  onReason: (reason: string) => void;
}) {
  return (
    <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-gray-800">
      <ManagerOnly
        capability="decision.override_type"
        text="This does not read as a refund decision. Only a manager can record it as one after all."
      >
        <label className="flex items-start gap-2 font-medium">
          <input
            type="checkbox"
            checked={open}
            onChange={(e) => onOpen(e.target.checked)}
            className="mt-0.5"
          />
          <span>This is a refund decision after all</span>
        </label>
        {open && (
          <Field
            label="Why? (required)"
            htmlFor={`override-${id}`}
            hint="For example: partial award, only the employer share is refused. Kept on the claim timeline with your name."
          >
            <textarea
              id={`override-${id}`}
              rows={2}
              maxLength={1000}
              value={reason}
              onChange={(e) => onReason(e.target.value)}
              className={inputClass}
            />
          </Field>
        )}
      </ManagerOnly>
    </div>
  );
}
