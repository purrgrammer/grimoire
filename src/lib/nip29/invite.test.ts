import { describe, expect, it } from "vitest";
import { splitInvite } from "./invite";

describe("splitInvite", () => {
  it("separates the code from the reference", () => {
    expect(splitInvite("naddr1abc?invite=s3cret")).toEqual({
      identifier: "naddr1abc",
      invite: "s3cret",
    });
  });

  it("leaves a reference without a suffix alone", () => {
    expect(splitInvite("naddr1abc")).toEqual({ identifier: "naddr1abc" });
  });

  it("ignores a suffix it does not understand, keeping the reference", () => {
    expect(splitInvite("naddr1abc?ref=xyz")).toEqual({
      identifier: "naddr1abc",
    });
    expect(splitInvite("naddr1abc?")).toEqual({ identifier: "naddr1abc" });
    expect(splitInvite("naddr1abc?invite=")).toEqual({
      identifier: "naddr1abc",
    });
  });

  it("finds the code among other parameters and decodes it", () => {
    expect(splitInvite("naddr1abc?x=1&invite=a%20b&y=2")).toEqual({
      identifier: "naddr1abc",
      invite: "a b",
    });
  });
});
