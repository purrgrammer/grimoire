import type { WalletConnect } from "applesauce-wallet-connect";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import type { Transaction } from "@/types/wallet";

/**
 * An in-memory stand-in for a NIP-47 wallet service, for tests of the NWC
 * service and hook. No relay, no keys, no money.
 *
 * `list_transactions` is answered with the real filter semantics (NWC-05):
 * `from`/`until` inclusive on `created_at`, newest first, capped at `limit` —
 * a fake that returned everything regardless could not tell a refresh that
 * asks the right question from one that does not.
 *
 * It sends no notifications at all, which is the wallet this exists to model:
 * notifications are an optional extension (NWC-02).
 */
export interface FakeNwcWallet {
  /** Pass to `wallet$.next()`. */
  wallet: WalletConnect;
  /** The wallet's history; mutate it to record or settle a payment. */
  ledger: Transaction[];
  /** Every `list_transactions` request received, in order. */
  listRequests: Array<Record<string, unknown>>;
  /**
   * What `pay_invoice` does to the ledger. Default: record the payment before
   * answering. Replace to model a wallet that records it late, or never.
   */
  onPay: (payment: Transaction) => void;
}

/** The payment hash a preimage settles. */
export function paymentHashOf(preimage: string): string {
  return bytesToHex(sha256(hexToBytes(preimage)));
}

export function fakeTransaction(
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    type: "incoming",
    amount: 1000,
    created_at: 1_700_000_000,
    payment_hash: "0".repeat(64),
    ...overrides,
  };
}

export function createFakeNwcWallet(
  initial: Transaction[] = [],
  /** `created_at` and preimage of the payment `pay_invoice` makes. */
  payment: { created_at: number; preimage: string } = {
    created_at: 1_700_000_500,
    preimage: "11".repeat(32),
  },
): FakeNwcWallet {
  const fake: FakeNwcWallet = {
    ledger: [...initial],
    listRequests: [],
    onPay: (tx) => fake.ledger.push(tx),
    wallet: {
      async listTransactions(params: {
        from?: number;
        until?: number;
        limit?: number;
      }) {
        fake.listRequests.push({ ...params });
        const { from = 0, until = Infinity, limit = Infinity } = params ?? {};
        const transactions = fake.ledger
          .filter((tx) => tx.created_at >= from && tx.created_at <= until)
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, limit)
          // A fresh object per answer, as a decoded response would be
          .map((tx) => ({ ...tx }));
        return { transactions };
      },
      async getBalance() {
        return { balance: 21_000 };
      },
      async payInvoice(invoice: string) {
        fake.onPay({
          type: "outgoing",
          invoice,
          amount: 5000,
          created_at: payment.created_at,
          settled_at: payment.created_at,
          payment_hash: paymentHashOf(payment.preimage),
          preimage: payment.preimage,
        });
        return { preimage: payment.preimage };
      },
    } as unknown as WalletConnect,
  };
  return fake;
}
