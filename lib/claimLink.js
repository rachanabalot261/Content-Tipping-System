// The off-chain half of a claim link. It needs only ethers, no chain and no server.
import { Wallet } from "ethers";

/** A new key pair for one tip: its address goes into the contract, its private key goes to the creator. */
export function createOneTimeKey() {
  return Wallet.createRandom();
}

/**
 * The creator's side: sign with the one-time key that `receiver` gets the tip.
 * The signed data (EIP-712) names the chain, the contract, the tip and the receiver. A signature is therefore
 * useless on another chain, for another contract, for another tip and for another receiver.
 */
export function signClaim(oneTimeKey, { chainId, contract, tipId, receiver }) {
  const domain = { name: "Content Tipping System", version: "1", chainId, verifyingContract: contract };
  const types = {
    Claim: [
      { name: "tipId", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
  };
  return oneTimeKey.signTypedData(domain, types, { tipId, receiver });
}
