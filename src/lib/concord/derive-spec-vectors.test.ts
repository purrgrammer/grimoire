import { describe, expect, it } from "vitest";

import {
  accessGroupKey,
  banlistLocator,
  everyoneLocator,
  baseRekeyGroupKey,
  bytesToHex,
  channelGroupKey,
  channelRekeyGroupKey,
  communityIdOf,
  controlGroupKey,
  controlSignerGroupKey,
  dissolvedGroupKey,
  epochKeyCommitment,
  grantLocator,
  guestbookGroupKey,
  inviteBundleKey,
  pinsLocator,
  recipientLocator,
  voiceGroupKey,
  voiceMediaKey,
  voiceSenderKey,
  writerGroupKey,
} from "./derive";

/**
 * The spec's own test vectors — CORD-02 Appendix A.6, at spec head `7e4eb23`.
 *
 * `derive.test.ts` pins this port against armada `bc19d1f`; these pin it
 * against the published protocol, which is the only thing that proves two
 * independent implementations will address the same planes. Inputs are the
 * spec's: `secret` = 00 01 … 1f, `id` = ff fe … e0 (as both community_id and
 * channel_id), `alt` = 11×32, epoch 0 unless noted. Coordinates use
 * community_id 01×32, channel_id 02×32, member 03×32.
 *
 * Labels this build does not derive (`concord/wrap-owner`, `concord/everyone`,
 * `concord/acl`, `concord/sync`, `concord/writers`, `concord/tenure`,
 * `concord/edition-binding`) have no entry here; `docs/concord-compliance.md`
 * tracks them.
 */
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i);
const ID = Uint8Array.from({ length: 32 }, (_, i) => 0xff - i);
const ALT = new Uint8Array(32).fill(0x11);
const C01 = new Uint8Array(32).fill(0x01);
const C02 = new Uint8Array(32).fill(0x02);
const C03 = new Uint8Array(32).fill(0x03);

describe("CORD-02 Appendix A.6 test vectors (spec 7e4eb23)", () => {
  it("derives the coordinates", () => {
    expect(bytesToHex(grantLocator(C01, C03))).toBe(
      "087cc31d524f398b0810e36aa18b9d135427514c3788382c39c50c0bc50381f3",
    );
    expect(bytesToHex(banlistLocator(C01))).toBe(
      "cf2767777adcceb8a2ce51d5c3d3c20de9c74bf4867bc2373e5b12eacb5c73d8",
    );
    expect(bytesToHex(everyoneLocator(C01))).toBe(
      "3fbe677b7b2bbddc50d08a428d4e61c8e4c7fdba586d13f1b0f421ab906eeebd",
    );
    expect(bytesToHex(pinsLocator(C01, C02))).toBe(
      "6e1aa2cb6c78baed7d417d2f6432b1b651b8b605db58515d0749f400b0593a00",
    );
  });

  it("derives the plane addresses", () => {
    const channel = channelGroupKey(SECRET, ID, 0);
    // scalar_normalize is the identity on a valid scalar, so the sk IS the seed.
    expect(bytesToHex(channel.sk)).toBe(
      "1a99a5958bf9fcc5336e6e19db42aabf36ffbfa12f38a1d5fbde2ae383ed751b",
    );
    expect(channel.pk).toBe(
      "7a5c5dff759a63f1fc2779864487432bae3d1ea72c4ffabd39f4c1fdaf62097a",
    );
    expect(channelGroupKey(SECRET, ID, 0x0102030405060708n).pk).toBe(
      "f20c7d192cc87615d7341e86f38f85303f4708b40232d4fea521ab8217767391",
    );
    expect(controlGroupKey(SECRET, ID, 0).pk).toBe(
      "c43df20bf4d6eeaea5149619662ffe9b211f31e11bb4a59f56b6e906f702d46f",
    );
    expect(controlSignerGroupKey(SECRET, ID, 0).pk).toBe(
      "718aef388257f3fd9f1bfae5cf2cbd0594a2ffc31adb5c1fe22c502c046acaee",
    );
    expect(guestbookGroupKey(SECRET, ID, 0).pk).toBe(
      "ad09de582026fa7a052db18bb5827fa24c15e929d59aadcc91efb8508f5368ad",
    );
    expect(channelRekeyGroupKey(SECRET, ID, 1).pk).toBe(
      "7c55cdb957e9db2b4800d687b2a07d3f7066b1a35824a1e86ba871f55e87e8b5",
    );
    expect(baseRekeyGroupKey(SECRET, ID, 1).pk).toBe(
      "fb2fa44fba66ba15595f784255a1cb569531db8784432ac0e4fe838498dd9dea",
    );
    expect(writerGroupKey(SECRET, ID, 1).pk).toBe(
      "7a5b45238020c162ffb7237c680934cf088ddfa47e1d5e2d630450672bc32555",
    );
    expect(accessGroupKey(SECRET, ID, 0).pk).toBe(
      "901126284c4d1dfd5e753aa866e28b498825c3382611d1f5d5e929de0bcae15e",
    );
    expect(dissolvedGroupKey(ID).pk).toBe(
      "4d3d55d88fdf9d9c2089651e5cbb0dfa93b6b9b10cdcb2319b0dce1a1398096a",
    );
  });

  it("derives the locators and keys", () => {
    expect(bytesToHex(recipientLocator(SECRET, ALT, ID, 3))).toBe(
      "342deb400e191f0f52c81f27600934552550beb85aa9bf169f02d0e7f826cf74",
    );
    expect(bytesToHex(inviteBundleKey(new Uint8Array(16).fill(0x07)))).toBe(
      "94bf8b0d89e579ddaeccf8d9db3f5de5c86a1259c597f2560ff0120173bc5e1f",
    );
    expect(bytesToHex(communityIdOf(SECRET, ALT))).toBe(
      "2b790bd59df98bdc52092b74ebd6933a89ef8eaeecc9030861cbdeae7c814c46",
    );
    expect(bytesToHex(epochKeyCommitment(2, SECRET))).toBe(
      "3e6d6a3c9973c16d1ca7c5602d36979927c55c21a7e2c840f883af3f047e80a4",
    );
  });

  it("derives the CORD-07 voice keys", () => {
    const media = voiceMediaKey(SECRET, ID, 0);
    expect(bytesToHex(media)).toBe(
      "8ab5b935c5e17f156563860ae6263f3700bfd836c326f8b3d7082be2fbaef6a0",
    );
    expect(voiceGroupKey(SECRET, ID, 0).pk).toBe(
      "7591f1306c265ee1dce6a07b72c76fadb3af13bf9ccce0d284cb3af6134211a1",
    );
    expect(
      bytesToHex(voiceSenderKey(media, "00112233445566778899aabbccddeeff")),
    ).toBe("9ce1c11a39ce16a84b72c2697724a39e5c41ec07f4d703dcb01241271837599e");
  });
});
