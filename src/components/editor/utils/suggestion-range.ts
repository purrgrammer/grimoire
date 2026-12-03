import type { Range } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";

/** Stands in for an inline node (a mention, an emoji) so offsets stay aligned. */
const LEAF = "￼";

/**
 * The range a picked suggestion should replace: tiptap's range, extended to the
 * end of the token the caret sits in.
 *
 * `findSuggestionMatch` only reads the text BEFORE the caret, so its range ends
 * at the caret. Pick a suggestion with the caret inside a word — `@ali|ce`,
 * which is what tapping into a half-typed mention on a phone gives you — and
 * only `@ali` is replaced: the mention lands in front of a stray `ce`.
 *
 * The token ends where tiptap's own match would have ended had the caret been
 * at its end: at whitespace, at another trigger character, or at an inline
 * node. It never crosses into the next block.
 */
export function suggestionTokenRange(
  state: EditorState,
  range: Range,
  triggerChar: string,
): Range {
  const size = state.doc.content.size;
  if (range.to < 0 || range.to > size) return range;

  const $to = state.doc.resolve(range.to);
  if (!$to.parent.isTextblock) return range;

  const rest = $to.parent.textBetween(
    $to.parentOffset,
    $to.parent.content.size,
    undefined,
    LEAF,
  );

  let extra = 0;
  for (const char of rest) {
    if (/\s/.test(char) || char === LEAF || char === triggerChar) break;
    extra += char.length;
  }

  return extra ? { from: range.from, to: range.to + extra } : range;
}
