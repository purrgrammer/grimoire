// @vitest-environment jsdom
/**
 * Paying through `useWallet` must leave the transaction list holding the new
 * payment even when the wallet sends no notification — notifications are an
 * optional NWC extension, and the list used to refresh on nothing else (#287).
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useWallet } from "./useWallet";
import { clearWallet, transactionsState$, wallet$ } from "@/services/nwc";
import {
  createFakeNwcWallet,
  fakeTransaction,
  paymentHashOf,
} from "@/test/fake-nwc-wallet";

const PREIMAGE = "11".repeat(32);

afterEach(() => {
  cleanup();
  clearWallet();
});

describe("useWallet().payInvoice", () => {
  it("lists the new payment without a wallet notification", async () => {
    const fake = createFakeNwcWallet(
      [
        fakeTransaction({
          created_at: 1_700_000_400,
          payment_hash: "a".repeat(64),
        }),
      ],
      { created_at: 1_700_000_500, preimage: PREIMAGE },
    );
    wallet$.next(fake.wallet);

    const { result } = renderHook(() => useWallet());
    await act(() => result.current.loadTransactions());
    expect(transactionsState$.value.items).toHaveLength(1);

    await act(() => result.current.payInvoice("lnbc1fake"));

    await waitFor(() =>
      expect(
        transactionsState$.value.items.map((tx) => tx.payment_hash),
      ).toEqual([paymentHashOf(PREIMAGE), "a".repeat(64)]),
    );
    expect(result.current.transactionsState.items).toHaveLength(2);
  });
});
