/**
 * Says a list's keyboard selection aloud. The selected row is marked, not
 * focused, so without this a screen reader would hear nothing move.
 * Pass `status` from `useKeyboardSelection`.
 */
export function KeyboardSelectionStatus({ status }: { status: string }) {
  return (
    <span role="status" className="sr-only" data-keyboard-selection-status="">
      {status}
    </span>
  );
}
