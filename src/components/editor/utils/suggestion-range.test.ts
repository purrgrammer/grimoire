// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Mention from "@tiptap/extension-mention";
import { suggestionTokenRange } from "./suggestion-range";

// ProseMirror requires layout APIs that jsdom lacks
beforeAll(() => {
  const rect = {
    x: 0,
    y: 0,
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    toJSON: () => ({}),
  };
  HTMLElement.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = (() => []) as any;
  document.elementFromPoint = (() => null) as any;
});

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function setup(content: string) {
  editor = new Editor({
    extensions: [StarterKit, Mention.configure({ suggestion: { char: "@" } })],
    content,
  });
  return editor;
}

/** Replace `range` with a mention, the way both composers do. */
function pick(instance: Editor, range: { from: number; to: number }) {
  instance
    .chain()
    .insertContentAt(suggestionTokenRange(instance.state, range, "@"), [
      { type: "mention", attrs: { id: "pk", label: "alice" } },
      { type: "text", text: " " },
    ])
    .run();
  return instance.getText();
}

describe("suggestionTokenRange", () => {
  it("leaves a range that already ends the token alone", () => {
    const instance = setup("<p>hey @ali</p>");
    // "hey " is 1..5, "@ali" is 5..9
    expect(
      suggestionTokenRange(instance.state, { from: 5, to: 9 }, "@"),
    ).toEqual({ from: 5, to: 9 });
  });

  it("takes the rest of the word when the caret is inside it", () => {
    // caret at "@ali|ce": tiptap's range stops at the caret
    const instance = setup("<p>hey @alice there</p>");
    expect(
      suggestionTokenRange(instance.state, { from: 5, to: 9 }, "@"),
    ).toEqual({ from: 5, to: 11 });
  });

  it("leaves no characters behind after a pick made mid-word", () => {
    const instance = setup("<p>hey @alice</p>");
    expect(pick(instance, { from: 5, to: 9 })).toBe("hey @alice ");
  });

  it("stops at the next trigger character", () => {
    const instance = setup("<p>@ali@bob</p>");
    expect(
      suggestionTokenRange(instance.state, { from: 1, to: 3 }, "@"),
    ).toEqual({ from: 1, to: 5 });
  });

  it("stops at an inline node", () => {
    const instance = setup("<p>@al</p>");
    instance.commands.insertContentAt(4, {
      type: "mention",
      attrs: { id: "pk2", label: "bob" },
    });
    expect(
      suggestionTokenRange(instance.state, { from: 1, to: 3 }, "@"),
    ).toEqual({ from: 1, to: 4 });
  });

  it("never crosses into the next paragraph", () => {
    const instance = setup("<p>@ali</p><p>ce</p>");
    expect(
      suggestionTokenRange(instance.state, { from: 1, to: 5 }, "@"),
    ).toEqual({ from: 1, to: 5 });
  });

  it("returns a range it cannot resolve untouched", () => {
    const instance = setup("<p>@ali</p>");
    expect(
      suggestionTokenRange(instance.state, { from: 1, to: 999 }, "@"),
    ).toEqual({ from: 1, to: 999 });
  });
});
