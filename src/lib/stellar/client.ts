import {
  Asset,
  FeeBumpTransaction,
  Horizon,
  Memo,
  Operation,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import type { StellarPaymentRequest } from "@/lib/types/domain";
import { assertMemoWithinByteLimit } from "@/lib/stellar/memo";
import { assertStellarNetworkConfig, getStellarHorizonUrl } from "@/lib/stellar/network-config";

export function getHorizonServer() {
  const { horizonUrl } = assertStellarNetworkConfig();
  return new Horizon.Server(horizonUrl);
}

export async function getNativeBalance(publicKey: string) {
  return (await getNativeAccountSnapshot(publicKey)).balance;
}

export type NativeAccountSnapshot = {
  publicKey: string;
  balance: string;
  baseReserveStroops: string;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
  buyingLiabilities: string;
  sellingLiabilities: string;
  fetchedAt: string;
};

/** Loads the account inputs used for a spendable-balance estimate. */
export async function getNativeAccountSnapshot(publicKey: string): Promise<NativeAccountSnapshot> {
  const server = getHorizonServer();
  const [account, root] = await Promise.all([server.loadAccount(publicKey), server.root()]);
  const rootReserve = (root as unknown as { base_reserve_in_stroops?: string | number }).base_reserve_in_stroops;
  const native = account.balances.find((balance) => balance.asset_type === "native");
  const nativeRecord = native as
    | (typeof account.balances[number] & {
        buying_liabilities?: string;
        selling_liabilities?: string;
      })
    | undefined;

  return {
    publicKey,
    balance: nativeRecord?.balance ?? "0",
    baseReserveStroops: (rootReserve ?? "5000000").toString(),
    subentryCount: account.subentry_count ?? 0,
    numSponsoring: account.num_sponsoring ?? 0,
    numSponsored: account.num_sponsored ?? 0,
    buyingLiabilities: nativeRecord?.buying_liabilities ?? "0",
    sellingLiabilities: nativeRecord?.selling_liabilities ?? "0",
    fetchedAt: new Date().toISOString(),
  };
}

export async function buildUnsignedPaymentTransaction(request: StellarPaymentRequest, sourcePublicKey: string) {
  // Refuse an oversized memo before any network call or XDR work, so the failure
  // is a validation error and not a late SDK exception.
  if (request.memo !== undefined) {
    assertMemoWithinByteLimit(request.memo);
  }
  const { networkPassphrase } = assertStellarNetworkConfig();
  const server = getHorizonServer();
  const sourceAccount = await server.loadAccount(sourcePublicKey);

  const transaction = new TransactionBuilder(sourceAccount, {
    fee: (await server.fetchBaseFee()).toString(),
    networkPassphrase,
  })
    .addOperation(
      Operation.payment({
        destination: request.destination,
        asset: Asset.native(),
        amount: request.amountXLM,
      })
    )
    .addMemo(Memo.text(request.memo ?? "Fortexa payment"))
    .setTimeout(180)
    .build();

  return {
    xdr: transaction.toXDR(),
    networkPassphrase,
  };
}

export type SignedXdrSourceResult =
  | {
      ok: true;
      sourceAccount: string;
      isFeeBump: boolean;
      payment: { destination: string; amountXLM: string; asset: "native"; memo?: string } | null;
    }
  | { ok: false; reason: "malformed" };

/**
 * Decodes a signed transaction XDR (without submitting it to Horizon) and
 * extracts the transaction-level source account.
 *
 * For a regular Transaction, this is `transaction.source`.
 * For a FeeBumpTransaction, the outer envelope's `source`/`feeSource` pays
 * the fee but does not "own" the operations, so we resolve to the inner
 * transaction's source account instead — that's the account whose signed
 * intent actually matches the session wallet.
 *
 * Returns `{ ok: false, reason: "malformed" }` instead of throwing so
 * callers can return a clean 400 response.
 */
export function decodeSignedXdrSourceAccount(signedXdr: string): SignedXdrSourceResult {
  const { networkPassphrase } = assertStellarNetworkConfig();

  let decoded: Transaction | FeeBumpTransaction;
  try {
    decoded = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (decoded instanceof FeeBumpTransaction) {
    decoded = decoded.innerTransaction;
  }

  const operation = decoded.operations.length === 1 ? decoded.operations[0] : undefined;
  const memoValue = decoded.memo.type === "text" ? decoded.memo.value : undefined;
  const payment = operation?.type === "payment" && operation.asset.isNative()
    ? {
        destination: operation.destination,
        amountXLM: operation.amount,
        asset: "native" as const,
        memo: memoValue === undefined
          ? undefined
          : typeof memoValue === "string"
            ? memoValue
            : memoValue.toString("utf8"),
      }
    : null;

  return {
    ok: true,
    sourceAccount: decoded.source,
    isFeeBump: false,
    payment,
  };
}

export async function submitSignedTransactionXdr(signedXdr: string) {
  const { networkPassphrase } = assertStellarNetworkConfig();
  const server = getHorizonServer();
  const transaction = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  const submitted = await server.submitTransaction(transaction);

  return {
    hash: submitted.hash,
    status: submitted.successful ? "submitted" : "unknown",
    ledger: submitted.ledger,
    resultXdr: submitted.result_xdr,
  };
}

export { getStellarHorizonUrl };

import { Keypair } from "@stellar/stellar-sdk";

export function verifySignedXdrSigner(signedXdr: string, publicKey: string): boolean {
  const { networkPassphrase } = assertStellarNetworkConfig();

  let decoded;
  try {
    decoded = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  } catch {
    return false;
  }

  const kp = Keypair.fromPublicKey(publicKey);
  const hash = decoded.hash();
  
  for (const sig of decoded.signatures) {
    try {
      if (kp.verify(hash, sig.signature())) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}
