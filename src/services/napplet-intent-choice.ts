/**
 * The "open with…" chooser's state: the questions waiting for an answer and
 * who is listening for them.
 *
 * Its own module, importing nothing but the defaults store, because the
 * chooser dialog is mounted in `AppShell` — on every page, at startup — and
 * it used to import this from `napplet-intent`, which re-exports Kehto's
 * catalog resolver. That one import put `@kehto/shell`, `@kehto/services`
 * and `@kehto/runtime` (~170 kB minified) into the entry chunk for every
 * visitor, when the resolver is only needed once a napplet actually sends an
 * intent. `napplet-intent` still owns the resolution; it imports
 * `askUserToChoose` from here.
 */

import { setDefaultHandler } from "./napplet-intent-defaults";

export interface IntentChooserCandidate {
  dTag: string;
  title?: string;
}

export interface NappletIntentChoice {
  key: string;
  archetype: string;
  sender: string;
  candidates: IntentChooserCandidate[];
  resolve: (choice: { dTag: string; remember: boolean } | null) => void;
}

/** Long enough to be a real decision, short enough not to be a leak. */
const CHOOSER_TIMEOUT_MS = 120_000;

const choices = new Map<string, NappletIntentChoice>();
const choiceListeners = new Set<(c: NappletIntentChoice[]) => void>();
let choiceCounter = 0;

function emitChoices(): void {
  const snapshot = [...choices.values()];
  choiceListeners.forEach((listener) => listener(snapshot));
}

export function subscribeNappletIntentChoice(
  listener: (choices: NappletIntentChoice[]) => void,
): () => void {
  choiceListeners.add(listener);
  listener([...choices.values()]);
  return () => choiceListeners.delete(listener);
}

/**
 * "The shell SHOULD offer an 'open with…' chooser when handler: 'choose', or
 * when no default exists and more than one candidate is available."
 *
 * Remembering here is a user action setting a default, which is the only way a
 * default may ever change — a napplet must not be able to.
 */
export function askUserToChoose(
  archetype: string,
  candidates: IntentChooserCandidate[],
  sender: string,
): Promise<string | undefined> {
  return new Promise((resolveChoice) => {
    const key = `choice-${++choiceCounter}`;
    // A chooser nobody answers must not hold the calling napplet's
    // `intent.invoke` open forever: the chooser is mounted globally, so an
    // unmount without an answer would leave the promise unresolved with nothing
    // left on screen to resolve it. Unanswered means "no handler chosen".
    const timer = setTimeout(() => {
      choices.delete(key);
      emitChoices();
      resolveChoice(undefined);
    }, CHOOSER_TIMEOUT_MS);

    choices.set(key, {
      key,
      archetype,
      sender,
      candidates,
      resolve: (choice) => {
        clearTimeout(timer);
        choices.delete(key);
        emitChoices();
        if (!choice) return resolveChoice(undefined);
        if (choice.remember) setDefaultHandler(archetype, choice.dTag);
        resolveChoice(choice.dTag);
      },
    });
    emitChoices();
  });
}
