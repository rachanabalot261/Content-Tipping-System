// npm run gas: executes the same tips with the old and the new version, and prints the gas table of the README.
import { network } from "hardhat";
import { Wallet } from "ethers";
import { signClaim } from "../lib/claimLink.js";

const { ethers, networkHelpers } = await network.create();
const [alice, bob, carol, dave] = await ethers.getSigners();
const value = ethers.parseEther("0.01");
const texts = ["https://example.com/videos/how-rainbows-work", "Great video, thank you!"];

// A fixed date and a fixed key: the price of a transaction depends on its bytes, and the table shall not change.
const start = Date.UTC(2030, 0, 1) / 1000;
await networkHelpers.time.increaseTo(start);
const oneTimeKey = new Wallet(ethers.id("one-time key for the gas table"));

const gasOf = async (sending) => Number((await (await sending).wait()).gasUsed);
const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);

/** Gas of ten tips from Alice to Bob. */
async function tenTips(contract) {
  await contract.connect(alice).sendTip(dave, ...texts, { value }); // so that the contract is already in use
  const gas = [];
  for (let i = 0; i < 10; i++) gas.push(await gasOf(contract.connect(alice).sendTip(bob, ...texts, { value })));
  return gas;
}

const oldVersion = await ethers.deployContract("OldProject");
const newVersion = await ethers.deployContract("TippingSystem");
const before = await tenTips(oldVersion);
const after = await tenTips(newVersion);
const withdraw = await gasOf(newVersion.connect(bob).withdraw(bob));

const link = () => newVersion.connect(alice).sendTipByLink(oneTimeKey, start + 7 * 24 * 60 * 60, ...texts, { value });
const claimed = Number(await newVersion.nextTipId());
const tipByLink = await gasOf(link());
await link();
const { chainId } = await ethers.provider.getNetwork();
const claim = { chainId, contract: await newVersion.getAddress(), tipId: claimed, receiver: carol.address };
const claimTip = await gasOf(newVersion.connect(dave).claimTip(claimed, carol, await signClaim(oneTimeKey, claim)));
await networkHelpers.time.increase(8 * 24 * 60 * 60);
const refundTip = await gasOf(newVersion.connect(alice).refundTip(claimed + 1, alice));

const show = (gas) => gas.toLocaleString("en-US");
const row = (name, oldGas, newGas) =>
  console.log(
    `| ${name} | ${show(oldGas)} | ${show(newGas)} | ${Math.round((100 * (oldGas - newGas)) / oldGas)} % less |`,
  );

console.log("| Gas for | old version | new version | |");
console.log("|---|---:|---:|---:|");
row("first tip to a creator", before[0], after[0]);
row("each further tip to the same creator", before[1], after[1]);
row("1 tip and its withdrawal", before[0], after[0] + withdraw);
row("10 tips to one creator and one withdrawal", sum(before), sum(after) + withdraw);
console.log();
console.log(`New: withdrawal ${show(withdraw)}, tip by link ${show(tipByLink)}, claim ${show(claimTip)},`);
console.log(`refund ${show(refundTip)}.`);
