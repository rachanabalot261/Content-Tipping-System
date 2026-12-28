// Ordinary use of the contract: every function, every event and every custom error.
import { expect } from "chai";
import { network } from "hardhat";
import { createOneTimeKey, signClaim } from "../lib/claimLink.js";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const ETHER = ethers.parseEther("1");
const DAY = 24 * 60 * 60;
const YEAR = 365 * DAY;
const NOBODY = ethers.ZeroAddress;

async function deploy() {
  const [alice, bob, carol, dave] = await ethers.getSigners();
  const tipping = await ethers.deployContract("TippingSystem");
  return { tipping, alice, bob, carol, dave };
}

/** Alice has tipped Bob 1 Ether. */
async function withCredit() {
  const all = await deploy();
  await all.tipping.connect(all.alice).sendTip(all.bob, "video-42", "Great video!", { value: ETHER });
  return all;
}

/** Alice has sent 1 Ether by link. The tip has number 1. `sign` is what the creator does with the one-time key. */
async function withOpenTip() {
  const all = await deploy();
  const oneTimeKey = createOneTimeKey();
  const deadline = (await time.latest()) + 7 * DAY;
  await all.tipping.connect(all.alice).sendTipByLink(oneTimeKey, deadline, "video-42", "", { value: ETHER });

  const { chainId } = await ethers.provider.getNetwork();
  const contract = await all.tipping.getAddress();
  const sign = (receiver) =>
    signClaim(oneTimeKey, { chainId, contract, tipId: 1, receiver: receiver.address ?? receiver });
  return { ...all, oneTimeKey, deadline, sign };
}

describe("Tips to an address", () => {
  it("keeps the money for the creator", async () => {
    const { tipping, alice, bob } = await loadFixture(deploy);

    const tx = tipping.connect(alice).sendTip(bob, "video-42", "Great video!", { value: ETHER });

    await expect(tx).to.changeEtherBalances(ethers, [alice, tipping, bob], [-ETHER, ETHER, 0n]);
    expect(await tipping.credits(bob)).to.equal(ETHER);
    expect(await tipping.totalOwed()).to.equal(ETHER);
  });

  it("adds up the tips of several people", async () => {
    const { tipping, alice, bob, carol } = await loadFixture(withCredit);

    await tipping.connect(carol).sendTip(bob, "video-42", "", { value: 5n });
    await tipping.connect(alice).sendTip(carol, "blog", "", { value: 7n });

    expect(await tipping.credits(bob)).to.equal(ETHER + 5n);
    expect(await tipping.credits(carol)).to.equal(7n);
    expect(await tipping.totalOwed()).to.equal(ETHER + 12n);
  });

  it("writes the texts to the event log, where a creator can find all tips", async () => {
    const { tipping, alice, bob, carol } = await loadFixture(deploy);

    await expect(tipping.connect(alice).sendTip(bob, "video-42", "Great video!", { value: 3n }))
      .to.emit(tipping, "TipSent")
      .withArgs(1, alice, bob, "video-42", 3, "Great video!");
    await tipping.connect(alice).sendTip(carol, "blog", "", { value: 4n });
    await tipping.connect(carol).sendTip(bob, "video-43", "More!", { value: 5n });

    const tipsForBob = await tipping.queryFilter(tipping.filters.TipSent(null, null, bob));
    expect(tipsForBob.map((tip) => tip.args.id)).to.deep.equal([1n, 3n]);
    expect(tipsForBob.map((tip) => tip.args.message)).to.deep.equal(["Great video!", "More!"]);
  });

  it("refuses a tip without money", async () => {
    const { tipping, alice, bob } = await loadFixture(deploy);

    await expect(tipping.connect(alice).sendTip(bob, "", "")).to.be.revertedWithCustomError(tipping, "NoEtherSent");
  });

  it("refuses receivers that could never withdraw: the zero address and the contract itself", async () => {
    const { tipping, alice } = await loadFixture(deploy);

    for (const receiver of [NOBODY, await tipping.getAddress()]) {
      await expect(tipping.connect(alice).sendTip(receiver, "", "", { value: 1n }))
        .to.be.revertedWithCustomError(tipping, "InvalidReceiver")
        .withArgs(receiver);
    }
  });

  it("refuses a tip to yourself", async () => {
    const { tipping, alice } = await loadFixture(deploy);

    await expect(tipping.connect(alice).sendTip(alice, "", "", { value: 1n })).to.be.revertedWithCustomError(
      tipping,
      "CannotTipYourself",
    );
  });
});

describe("Withdraw", () => {
  it("pays out the whole credit once", async () => {
    const { tipping, bob } = await loadFixture(withCredit);

    const tx = tipping.connect(bob).withdraw(bob);

    await expect(tx).to.changeEtherBalances(ethers, [bob, tipping], [ETHER, -ETHER]);
    await expect(tx).to.emit(tipping, "Withdrawn").withArgs(bob, bob, ETHER);
    expect(await tipping.credits(bob)).to.equal(0);
    expect(await tipping.totalOwed()).to.equal(0);
    await expect(tipping.connect(bob).withdraw(bob)).to.be.revertedWithCustomError(tipping, "NothingToWithdraw");
  });

  it("pays to another address if the creator says so", async () => {
    const { tipping, bob, dave } = await loadFixture(withCredit);

    const tx = tipping.connect(bob).withdraw(dave);

    await expect(tx).to.changeEtherBalances(ethers, [dave, bob, tipping], [ETHER, 0n, -ETHER]);
    await expect(tx).to.emit(tipping, "Withdrawn").withArgs(bob, dave, ETHER);
  });

  it("gives nothing to people without a credit", async () => {
    const { tipping, carol } = await loadFixture(withCredit);

    await expect(tipping.connect(carol).withdraw(carol)).to.be.revertedWithCustomError(tipping, "NothingToWithdraw");
  });

  it("keeps the credit when the payment is impossible", async () => {
    const { tipping, bob } = await loadFixture(withCredit);

    await expect(tipping.connect(bob).withdraw(NOBODY))
      .to.be.revertedWithCustomError(tipping, "InvalidReceiver")
      .withArgs(NOBODY);
    await expect(tipping.connect(bob).withdraw(tipping)) // the contract itself accepts no plain Ether
      .to.be.revertedWithCustomError(tipping, "PaymentFailed")
      .withArgs(tipping);
    expect(await tipping.credits(bob)).to.equal(ETHER);
    expect(await tipping.totalOwed()).to.equal(ETHER);
  });
});

describe("Tips by link", () => {
  it("locks the money under the address of the one-time key", async () => {
    const { tipping, alice } = await loadFixture(deploy);
    const oneTimeKey = createOneTimeKey();
    const deadline = (await time.latest()) + 7 * DAY;

    const tx = tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "video-42", "For you", { value: ETHER });

    await expect(tx).to.changeEtherBalances(ethers, [alice, tipping], [-ETHER, ETHER]);
    await expect(tx)
      .to.emit(tipping, "TipSentByLink")
      .withArgs(1, alice, oneTimeKey, deadline, "video-42", ETHER, "For you");
    expect(await tipping.openTips(1)).to.deep.equal([alice.address, BigInt(deadline), oneTimeKey.address, ETHER]);
    expect(await tipping.totalOwed()).to.equal(ETHER);
    expect(await tipping.nextTipId()).to.equal(2);
  });

  it("refuses a tip without money and a tip without a key", async () => {
    const { tipping, alice, deadline, oneTimeKey } = await loadFixture(withOpenTip);

    await expect(tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "")).to.be.revertedWithCustomError(
      tipping,
      "NoEtherSent",
    );
    await expect(
      tipping.connect(alice).sendTipByLink(NOBODY, deadline, "", "", { value: 1n }),
    ).to.be.revertedWithCustomError(tipping, "InvalidClaimKey");
  });

  it("accepts a deadline from the next second up to one year, and nothing else", async () => {
    const { tipping, alice } = await loadFixture(deploy);
    const oneTimeKey = createOneTimeKey();
    const now = (await time.latest()) + 1000;
    const sendAt = async (timestamp, deadline) => {
      await time.setNextBlockTimestamp(timestamp);
      return tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "", { value: 1n });
    };

    await sendAt(now, now + 1);
    await sendAt(now + 10, now + 10 + YEAR);
    for (const [timestamp, deadline] of [
      [now + 20, now + 20], // the current second
      [now + 30, now + 30 + YEAR + 1], // one second too far
      [now + 40, (now + 40 + 7 * DAY) * 1000], // milliseconds instead of seconds
    ]) {
      await expect(sendAt(timestamp, deadline))
        .to.be.revertedWithCustomError(tipping, "InvalidDeadline")
        .withArgs(deadline);
    }
  });
});

describe("Claim", () => {
  it("pays a creator who has no Ether for gas, because anybody can send the claim", async () => {
    const { tipping, dave, sign } = await loadFixture(withOpenTip);
    const carol = ethers.Wallet.createRandom(); // a brand-new wallet, empty

    const tx = tipping.connect(dave).claimTip(1, carol, await sign(carol));

    await expect(tx).to.changeEtherBalances(ethers, [carol, tipping], [ETHER, -ETHER]);
    await expect(tx).to.emit(tipping, "TipClaimed").withArgs(1, carol, ETHER);
    expect(await tipping.openTips(1)).to.deep.equal([NOBODY, 0n, NOBODY, 0n]);
    expect(await tipping.totalOwed()).to.equal(0);
  });

  it("works until the last second of the deadline, and not one second longer", async () => {
    const { tipping, carol, deadline, sign } = await loadFixture(withOpenTip);
    const signature = await sign(carol);
    const beforeTheDeadline = await networkHelpers.takeSnapshot();

    await time.setNextBlockTimestamp(deadline + 1);
    await expect(tipping.claimTip(1, carol, signature))
      .to.be.revertedWithCustomError(tipping, "ClaimPeriodOver")
      .withArgs(deadline);

    await beforeTheDeadline.restore();
    await time.setNextBlockTimestamp(deadline);
    await expect(tipping.claimTip(1, carol, signature)).to.changeEtherBalance(ethers, carol, ETHER);
  });

  it("works only once", async () => {
    const { tipping, carol, sign } = await loadFixture(withOpenTip);
    const signature = await sign(carol);
    await tipping.claimTip(1, carol, signature);

    await expect(tipping.claimTip(1, carol, signature))
      .to.be.revertedWithCustomError(tipping, "TipNotOpen")
      .withArgs(1);
  });

  it("refuses a tip number that was never given out", async () => {
    const { tipping, carol, sign } = await loadFixture(withOpenTip);

    await expect(tipping.claimTip(2, carol, await sign(carol)))
      .to.be.revertedWithCustomError(tipping, "TipNotOpen")
      .withArgs(2);
  });

  it("refuses the signature of any other key, also of the tipper's own account", async () => {
    const { tipping, alice, carol } = await loadFixture(withOpenTip);
    const { chainId } = await ethers.provider.getNetwork();
    const claim = { chainId, contract: await tipping.getAddress(), tipId: 1, receiver: carol.address };

    for (const wrongKey of [createOneTimeKey(), alice]) {
      await expect(tipping.claimTip(1, carol, await signClaim(wrongKey, claim))).to.be.revertedWithCustomError(
        tipping,
        "WrongSignature",
      );
    }
  });

  it("refuses bytes that are not a signature", async () => {
    const { tipping, carol } = await loadFixture(withOpenTip);

    await expect(tipping.claimTip(1, carol, "0x1234"))
      .to.be.revertedWithCustomError(tipping, "ECDSAInvalidSignatureLength")
      .withArgs(2);
    await expect(
      tipping.claimTip(1, carol, ethers.ZeroHash + ethers.ZeroHash.slice(2) + "1b"),
    ).to.be.revertedWithCustomError(tipping, "ECDSAInvalidSignature");
  });

  it("keeps the tip open when the creator signed for the zero address by mistake", async () => {
    const { tipping, carol, sign } = await loadFixture(withOpenTip);

    await expect(tipping.claimTip(1, NOBODY, await sign(NOBODY)))
      .to.be.revertedWithCustomError(tipping, "InvalidReceiver")
      .withArgs(NOBODY);
    await expect(tipping.claimTip(1, carol, await sign(carol))).to.changeEtherBalance(ethers, carol, ETHER);
  });
});

describe("Refund", () => {
  it("gives the money back after the deadline, and not one second earlier", async () => {
    const { tipping, alice, deadline } = await loadFixture(withOpenTip);

    await time.setNextBlockTimestamp(deadline);
    await expect(tipping.connect(alice).refundTip(1, alice))
      .to.be.revertedWithCustomError(tipping, "ClaimPeriodNotOver")
      .withArgs(deadline);

    await time.setNextBlockTimestamp(deadline + 1);
    const tx = tipping.connect(alice).refundTip(1, alice);
    await expect(tx).to.changeEtherBalances(ethers, [alice, tipping], [ETHER, -ETHER]);
    await expect(tx).to.emit(tipping, "TipRefunded").withArgs(1, alice, alice, ETHER);
    expect(await tipping.openTips(1)).to.deep.equal([NOBODY, 0n, NOBODY, 0n]);
    expect(await tipping.totalOwed()).to.equal(0);
  });

  it("pays to another address if the tipper says so", async () => {
    const { tipping, alice, dave, deadline } = await loadFixture(withOpenTip);
    await time.increaseTo(deadline + 1);

    const tx = tipping.connect(alice).refundTip(1, dave);

    await expect(tx).to.changeEtherBalances(ethers, [dave, alice], [ETHER, 0n]);
    await expect(tx).to.emit(tipping, "TipRefunded").withArgs(1, alice, dave, ETHER);
  });

  it("is only for the tipper", async () => {
    const { tipping, bob, deadline } = await loadFixture(withOpenTip);
    await time.increaseTo(deadline + 1);

    await expect(tipping.connect(bob).refundTip(1, bob)).to.be.revertedWithCustomError(tipping, "NotTheTipper");
  });

  it("works only once, and not after a claim", async () => {
    const { tipping, alice, carol, deadline, sign } = await loadFixture(withOpenTip);
    await tipping.connect(alice).sendTipByLink(createOneTimeKey(), deadline, "", "", { value: 1n }); // tip 2
    await tipping.claimTip(1, carol, await sign(carol));
    await time.increaseTo(deadline + 1);
    await tipping.connect(alice).refundTip(2, alice);

    for (const tipId of [1, 2, 3]) {
      await expect(tipping.connect(alice).refundTip(tipId, alice))
        .to.be.revertedWithCustomError(tipping, "TipNotOpen")
        .withArgs(tipId);
    }
  });

  it("keeps the tip when the payment is impossible", async () => {
    const { tipping, alice, deadline } = await loadFixture(withOpenTip);
    await time.increaseTo(deadline + 1);

    await expect(tipping.connect(alice).refundTip(1, NOBODY)).to.be.revertedWithCustomError(tipping, "InvalidReceiver");
    await expect(tipping.connect(alice).refundTip(1, alice)).to.changeEtherBalance(ethers, alice, ETHER);
  });
});

describe("Nobody is in charge", () => {
  it("has exactly five functions that change something, and none for an owner", async () => {
    const { tipping } = await loadFixture(deploy);

    const changing = tipping.interface.fragments.filter((f) => f.type === "function" && !f.constant).map((f) => f.name);
    expect(changing).to.have.members(["sendTip", "withdraw", "sendTipByLink", "claimTip", "refundTip"]);
  });

  it("refuses Ether that arrives without a tip", async () => {
    const { tipping, alice } = await loadFixture(deploy);

    await expect(alice.sendTransaction({ to: tipping, value: 1n })).to.be.revertedWithoutReason(ethers);
    await expect(alice.sendTransaction({ to: tipping, value: 1n, data: "0x12345678" })).to.be.revertedWithoutReason(
      ethers,
    );
  });
});
