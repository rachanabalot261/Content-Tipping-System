// npm run demo: the whole story on a private chain inside this process. No real money, no keys, no internet.
import { network } from "hardhat";
import { createOneTimeKey, signClaim } from "../lib/claimLink.js";

const { ethers, networkHelpers, provider } = await network.create();
const [alice, bob, dave, mallory] = await ethers.getSigners();
const tipping = await ethers.deployContract("TippingSystem");
const contract = await tipping.getAddress();
const { chainId } = await ethers.provider.getNetwork();

const DAY = 24 * 60 * 60;
const GWEI = 10n ** 9n;
const eth = (text) => ({ value: ethers.parseEther(text) });
const show = (wei) => `${ethers.formatEther(wei).replace(/\.0$/, "")} ETH`;
const balance = (who) => ethers.provider.getBalance(who);
const inSevenDays = async () => (await networkHelpers.time.latest()) + 7 * DAY;

/** The name of the error with which the contract refuses a call. The call is only tried, not sent. */
async function refusal(contractFunction, ...args) {
  try {
    await contractFunction.staticCall(...args);
  } catch (error) {
    return tipping.interface.parseError(error.data).name;
  }
  throw new Error("The contract should have refused this call.");
}

console.log("1. A tip to an address");
await tipping.connect(alice).sendTip(bob, "video-42", "Great video!", eth("0.05"));
console.log(`   Alice tips Bob 0.05 ETH. The contract keeps ${show(await tipping.credits(bob))} for Bob.`);
await tipping.connect(bob).withdraw(bob);
console.log(`   Bob withdraws. Now the contract keeps ${show(await tipping.credits(bob))} for Bob.`);

console.log("\n2. A tip to Carol, who has no wallet yet");
const oneTimeKey = createOneTimeKey();
const tipId = await tipping.nextTipId();
await tipping.connect(alice).sendTipByLink(oneTimeKey, await inSevenDays(), "blog-7", "For you, Carol", eth("0.2"));
console.log(`   Alice makes a one-time key and tips its address 0.2 ETH. This is tip number ${tipId}.`);
console.log("   Alice sends the private key to Carol, for example in a chat message.");
const carol = ethers.Wallet.createRandom();
console.log(`   Carol makes a wallet. It has ${show(await balance(carol))}, so Carol can't pay for a transaction.`);
const signature = await signClaim(oneTimeKey, { chainId, contract, tipId, receiver: carol.address });
console.log(
  `   Carol signs with the one-time key: "tip ${tipId} goes to my new wallet". Dave sends this claim for Carol.`,
);

console.log("\n3. A thief reads the claim while it waits to be executed");
await provider.request({ method: "evm_setAutomine", params: [false] });
const fee = (tip) => ({ maxPriorityFeePerGas: tip * GWEI, maxFeePerGas: 500n * GWEI, gasLimit: 300_000 });
const claim = await tipping.connect(dave).claimTip(tipId, carol, signature, fee(1n));
const [waiting] = await provider.request({ method: "eth_pendingTransactions" });
const seen = tipping.interface.parseTransaction({ data: waiting.input }).args;
const reason = await refusal(tipping.connect(mallory).claimTip, seen.tipId, mallory, seen.signature);
const theft = await tipping.connect(mallory).claimTip(seen.tipId, mallory, seen.signature, fee(100n));
await networkHelpers.mine();
await provider.request({ method: "evm_setAutomine", params: [true] });
const theftReceipt = await ethers.provider.getTransactionReceipt(theft.hash);
const claimReceipt = await ethers.provider.getTransactionReceipt(claim.hash);
const result = (receipt) => (receipt.status === 1 ? "worked" : "refused");
console.log("   Mallory copies the signature, puts in another receiver and pays a higher fee to be first.");
console.log(`   Place ${theftReceipt.index + 1} in the block: Mallory's copy, ${result(theftReceipt)} (${reason}).`);
console.log(`   Place ${claimReceipt.index + 1} in the block: Carol's claim, ${result(claimReceipt)}.`);
console.log(`   Carol's wallet has ${show(await balance(carol))}.`);

console.log("\n4. A tip that nobody claims");
const lostTip = await tipping.nextTipId();
await tipping.connect(alice).sendTipByLink(createOneTimeKey(), await inSevenDays(), "blog-8", "", eth("0.1"));
console.log("   Alice tips 0.1 ETH by link again, but this link gets lost.");
const tooEarly = await refusal(tipping.connect(alice).refundTip, lostTip, alice);
console.log(`   Alice wants the money back at once: refused (${tooEarly}).`);
await networkHelpers.time.increase(8 * DAY);
const purse = ethers.Wallet.createRandom(); // a new address, so that its balance shows exactly what comes back
await tipping.connect(alice).refundTip(lostTip, purse);
console.log(`   Eight days later Alice gets ${show(await balance(purse))} back.`);

console.log(
  `\nAt the end the contract owes ${show(await tipping.totalOwed())} and holds ${show(await balance(contract))}.`,
);
