import { describe, it, expect } from "vitest";
import {
  CONTACT_PROFILE_LIMIT,
  contactsMissingProfiles,
} from "./contact-profiles";

const pk = (n: number) => n.toString(16).padStart(64, "0");
const list = (...tags: string[][]) => ({ tags });
const nobodyKnown = () => false;

describe("contactsMissingProfiles", () => {
  it("returns the contacts, most recently followed first", () => {
    expect(
      contactsMissingProfiles(
        list(["p", pk(1)], ["p", pk(2)], ["p", pk(3)]),
        nobodyKnown,
      ),
    ).toEqual([pk(3), pk(2), pk(1)]);
  });

  it("skips profiles that are already known", () => {
    expect(
      contactsMissingProfiles(
        list(["p", pk(1)], ["p", pk(2)]),
        (pubkey) => pubkey === pk(2),
      ),
    ).toEqual([pk(1)]);
  });

  it("asks for each contact once", () => {
    expect(
      contactsMissingProfiles(
        list(["p", pk(1)], ["p", pk(1).toUpperCase()], ["p", pk(1)]),
        nobodyKnown,
      ),
    ).toEqual([pk(1)]);
  });

  it("ignores anything that is not a pubkey", () => {
    expect(
      contactsMissingProfiles(
        list(
          ["p"],
          ["p", "not-hex"],
          ["p", "abc"],
          ["e", pk(9)],
          ["t", "nostr"],
          ["p", pk(1), "wss://relay.example", "pet"],
        ),
        nobodyKnown,
      ),
    ).toEqual([pk(1)]);
  });

  it("is capped, however long the list", () => {
    const huge = list(
      ...Array.from({ length: 5000 }, (_, i) => ["p", pk(i + 1)]),
    );

    const picked = contactsMissingProfiles(huge, nobodyKnown);

    expect(picked).toHaveLength(CONTACT_PROFILE_LIMIT);
    expect(picked[0]).toBe(pk(5000));
  });

  it("does not let known contacts use up the cap", () => {
    const tags = Array.from({ length: 20 }, (_, i) => ["p", pk(i + 1)]);

    expect(
      contactsMissingProfiles(list(...tags), (pubkey) => pubkey > pk(10), 5),
    ).toEqual([pk(10), pk(9), pk(8), pk(7), pk(6)]);
  });

  it("returns nothing for an empty list", () => {
    expect(contactsMissingProfiles(list(), nobodyKnown)).toEqual([]);
  });
});
