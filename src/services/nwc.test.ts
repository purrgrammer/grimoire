import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearWallet,
  loadTransactions,
  refreshTransactions,
  syncTransactionsAfterPayment,
  transactionsState$,
  wallet$,
} from "./nwc";
import {
  createFakeNwcWallet,
  fakeTransaction,
  paymentHashOf,
  type FakeNwcWallet,
} from "@/test/fake-nwc-wallet";

const PREIMAGE = "11".repeat(32);
const HASH = paymentHashOf(PREIMAGE);
const hash = (n: number) => n.toString(16).padStart(64, "0");

const listed = () =>
  transactionsState$.value.items.map((tx) => tx.payment_hash);

/** A wallet holding two older transactions, with the list already loaded. */
async function connect(fake: FakeNwcWallet) {
  wallet$.next(fake.wallet);
  await loadTransactions();
  fake.listRequests.length = 0;
}

const OLDER = fakeTransaction({
  created_at: 1_700_000_000,
  payment_hash: hash(1),
});
const NEWEST = fakeTransaction({
  created_at: 1_700_000_400,
  payment_hash: hash(2),
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  clearWallet();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("refreshTransactions", () => {
  it("lists a transaction newer than everything held", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    fake.ledger.push(
      fakeTransaction({ created_at: 1_700_000_900, payment_hash: HASH }),
    );
    await refreshTransactions();

    expect(listed()).toEqual([HASH, hash(2), hash(1)]);
  });

  it("lists a payment created in the same second as the newest one held", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    fake.ledger.push(
      fakeTransaction({
        type: "outgoing",
        created_at: NEWEST.created_at,
        payment_hash: HASH,
      }),
    );
    await refreshTransactions();

    expect(listed()).toContain(HASH);
    expect(listed()).toHaveLength(3);
  });

  it("lists a payment the wallet dates before the newest one held, in creation order", async () => {
    // A wallet may stamp an outgoing payment with the invoice's own timestamp.
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    fake.ledger.push(
      fakeTransaction({
        type: "outgoing",
        created_at: 1_700_000_200,
        payment_hash: HASH,
      }),
    );
    await refreshTransactions();

    expect(listed()).toEqual([hash(2), HASH, hash(1)]);
  });

  it("picks up the settled state of a transaction it already holds", async () => {
    const pending = fakeTransaction({
      created_at: 1_700_000_450,
      payment_hash: HASH,
    });
    const fake = createFakeNwcWallet([OLDER, NEWEST, pending]);
    await connect(fake);
    expect(transactionsState$.value.items[0].settled_at).toBeUndefined();

    fake.ledger[2] = { ...pending, settled_at: 1_700_000_460 };
    await refreshTransactions();

    expect(listed()).toEqual([HASH, hash(2), hash(1)]);
    expect(transactionsState$.value.items[0].settled_at).toBe(1_700_000_460);
  });

  it("changes nothing when the wallet has nothing new", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);
    const before = transactionsState$.value;

    await refreshTransactions();

    expect(listed()).toEqual([hash(2), hash(1)]);
    expect(transactionsState$.value.hasMore).toBe(before.hasMore);
    expect(transactionsState$.value.initialized).toBe(true);
  });

  it("does not load a list that was never opened", async () => {
    const fake = createFakeNwcWallet([OLDER]);
    wallet$.next(fake.wallet);

    await refreshTransactions();

    expect(fake.listRequests).toEqual([]);
    expect(transactionsState$.value.initialized).toBe(false);
  });

  it("drops an answer that arrives after the wallet was disconnected", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    const refresh = refreshTransactions();
    clearWallet();
    await refresh;

    expect(transactionsState$.value.items).toEqual([]);
    expect(transactionsState$.value.initialized).toBe(false);
  });
});

describe("syncTransactionsAfterPayment", () => {
  it("lists the payment at once when the wallet has already recorded it", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    const { preimage } = await fake.wallet.payInvoice("lnbc1fake");
    await syncTransactionsAfterPayment(preimage);

    expect(listed()).toEqual([HASH, hash(2), hash(1)]);
    expect(fake.listRequests).toHaveLength(1);
  });

  it("retries when the wallet answers pay_invoice before recording the payment", async () => {
    vi.useFakeTimers();
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);
    // Recorded 1.5s after pay_invoice was answered
    fake.onPay = (tx) => void setTimeout(() => fake.ledger.push(tx), 1500);

    const { preimage } = await fake.wallet.payInvoice("lnbc1fake");
    const sync = syncTransactionsAfterPayment(preimage);

    await vi.advanceTimersByTimeAsync(0);
    expect(listed()).not.toContain(HASH);
    await vi.advanceTimersByTimeAsync(1000);
    expect(listed()).not.toContain(HASH);
    await vi.advanceTimersByTimeAsync(3000);
    await sync;

    expect(listed()).toEqual([HASH, hash(2), hash(1)]);
    expect(fake.listRequests).toHaveLength(3);
  });

  it("gives up after three requests when the wallet never lists the payment", async () => {
    vi.useFakeTimers();
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);
    fake.onPay = () => {};

    const { preimage } = await fake.wallet.payInvoice("lnbc1fake");
    const sync = syncTransactionsAfterPayment(preimage);
    await vi.advanceTimersByTimeAsync(60_000);
    await sync;

    expect(fake.listRequests).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
    expect(listed()).toEqual([hash(2), hash(1)]);
  });

  it("is not satisfied by some other transaction arriving meanwhile", async () => {
    vi.useFakeTimers();
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);
    fake.onPay = (tx) => {
      // An unrelated incoming payment lands first; ours a second later.
      fake.ledger.push(
        fakeTransaction({ created_at: 1_700_000_480, payment_hash: hash(3) }),
      );
      setTimeout(() => fake.ledger.push(tx), 500);
    };

    const { preimage } = await fake.wallet.payInvoice("lnbc1fake");
    const sync = syncTransactionsAfterPayment(preimage);
    await vi.advanceTimersByTimeAsync(1000);
    await sync;

    expect(listed()).toEqual([HASH, hash(3), hash(2), hash(1)]);
    expect(fake.listRequests).toHaveLength(2);
  });

  it("without a usable preimage, stops at the first newly listed transaction", async () => {
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);

    await fake.wallet.payInvoice("lnbc1fake");
    await syncTransactionsAfterPayment("");

    expect(listed()).toEqual([HASH, hash(2), hash(1)]);
    expect(fake.listRequests).toHaveLength(1);
  });

  it("stops when the wallet is disconnected between attempts", async () => {
    vi.useFakeTimers();
    const fake = createFakeNwcWallet([OLDER, NEWEST]);
    await connect(fake);
    fake.onPay = () => {};

    const { preimage } = await fake.wallet.payInvoice("lnbc1fake");
    const sync = syncTransactionsAfterPayment(preimage);
    await vi.advanceTimersByTimeAsync(0);
    clearWallet();
    await vi.advanceTimersByTimeAsync(60_000);
    await sync;

    expect(fake.listRequests).toHaveLength(1);
  });

  it("makes no request when the list was never opened", async () => {
    const fake = createFakeNwcWallet([OLDER]);
    wallet$.next(fake.wallet);

    await syncTransactionsAfterPayment(PREIMAGE);

    expect(fake.listRequests).toEqual([]);
  });
});
