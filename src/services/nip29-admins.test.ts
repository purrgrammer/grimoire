import { beforeEach, describe, expect, it } from "vitest";
import db from "./db";
import { readGroupAdmins, rememberGroupAdmins } from "./nip29-admins";

const A = "a1".repeat(32);
const B = "b2".repeat(32);

beforeEach(async () => {
  await db.groupAdmins.clear();
});

describe("group admin cache", () => {
  it("remembers a group's admins under either spelling of its relay", async () => {
    await rememberGroupAdmins("wss://relay.example.com", "pizza", [A, B, A]);
    expect(await readGroupAdmins("wss://relay.example.com/", "pizza")).toEqual([
      A,
      B,
    ]);
  });

  it("keeps groups with the same id on different relays apart", async () => {
    await rememberGroupAdmins("wss://one.example.com", "pizza", [A]);
    await rememberGroupAdmins("wss://two.example.com", "pizza", [B]);
    expect(await readGroupAdmins("wss://one.example.com", "pizza")).toEqual([
      A,
    ]);
    expect(await readGroupAdmins("wss://two.example.com", "pizza")).toEqual([
      B,
    ]);
  });

  it("does not forget the admins when a relay answers with none", async () => {
    await rememberGroupAdmins("wss://relay.example.com", "pizza", [A]);
    await rememberGroupAdmins("wss://relay.example.com", "pizza", []);
    expect(await readGroupAdmins("wss://relay.example.com", "pizza")).toEqual([
      A,
    ]);
  });

  it("knows nothing about a group it never saw", async () => {
    expect(await readGroupAdmins("wss://relay.example.com", "nope")).toEqual(
      [],
    );
  });
});
