// The mistakes for `npm run mutants`. Each one is a list of changes: replace the first text by the second one, or
// remove it if there is no second one. The first text must occur exactly once in its file.
const box = (right, wrong = "") => ["contracts/CashBox.sol", right, wrong];
const tips = (right, wrong = "") => ["contracts/TippingSystem.sol", right, wrong];
const signing = (right, wrong = "") => ["lib/claimLink.js", right, wrong];

/** The hash that is signed, but with another EIP-712 domain than the right one. */
const hashWithDomain = (type, values) =>
  `keccak256(abi.encodePacked(hex"1901", keccak256(abi.encode(keccak256("EIP712Domain(${type})"), ` +
  `keccak256("Content Tipping System"), keccak256("1"), ${values})), ` +
  "keccak256(abi.encode(CLAIM_TYPEHASH, tipId, receiver))))";

export const mistakes = {
  // A check is missing.
  "tips without Ether are accepted": [box("require(msg.value > 0, NoEtherSent());")],
  "payments to the zero address are possible": [box("require(to != address(0), InvalidReceiver(to));")],
  "a failed payment is ignored": [box("require(paid, PaymentFailed(to));")],
  "the zero address can be tipped": [tips("creator != address(0) && ")],
  "the contract itself can be tipped": [tips(" && creator != address(this)")],
  "a tip to yourself is accepted": [tips("require(creator != msg.sender, CannotTipYourself());")],
  "a tip by link without a key is accepted": [tips("require(claimKey != address(0), InvalidClaimKey());")],
  "a deadline can be thousands of years away": [tips(" && deadline <= block.timestamp + MAX_CLAIM_PERIOD")],
  "a claim works after the deadline": [
    tips("require(block.timestamp <= tip.deadline, ClaimPeriodOver(tip.deadline));"),
  ],
  "a refund works before the deadline": [
    tips("require(block.timestamp > tip.deadline, ClaimPeriodNotOver(tip.deadline));"),
  ],
  "anybody can take the refund": [tips("require(msg.sender == tip.tipper, NotTheTipper());")],
  "the signature of any key is accepted": [tips("signature) == tip.claimKey", "signature) != address(0)")],

  // A comparison is wrong by one second.
  "the current second is accepted as a deadline": [tips("deadline > block.timestamp", "deadline >= block.timestamp")],
  "the longest claim period is one second too short": [
    tips("deadline <= block.timestamp +", "deadline < block.timestamp +"),
  ],
  "the last second for a claim is missing": [tips("block.timestamp <= tip.deadline", "block.timestamp < tip.deadline")],
  "a refund works one second too early": [tips("block.timestamp > tip.deadline", "block.timestamp >= tip.deadline")],

  // The books are wrong.
  "a new tip replaces the credit instead of adding to it": [
    tips("credits[creator] += msg.value", "credits[creator] = msg.value"),
  ],
  "two tips by link get the same number": [tips("nextTipId++;\n        openTips", "nextTipId;\n        openTips")],
  "the credit stays after a withdrawal": [tips("credits[msg.sender] = 0;")],
  "a withdrawal pays out all money of the contract": [tips("_pay(to, amount);", "_pay(to, address(this).balance);")],
  "the tip stays open after a claim": [tips("delete openTips[tipId];\n        emit TipClaimed", "emit TipClaimed")],
  "the tip stays open after a refund": [tips("delete openTips[tipId];\n        emit TipRefunded", "emit TipRefunded")],
  "a payment is not booked in totalOwed": [box("_totalOwed -= amount;")],
  "the event reports the credit after it was set to 0": [
    tips("Withdrawn(msg.sender, to, amount)", "Withdrawn(msg.sender, to, credits[msg.sender])"),
  ],

  // The payment comes in the wrong way or too early (re-entrancy).
  "payments hand over only 2300 gas": [
    box('(bool paid, ) = to.call{value: amount}("");', "bool paid = payable(to).send(amount);"),
  ],
  "withdraw pays first and changes the credit later": [
    tips("credits[msg.sender] = 0;"),
    tips("_pay(to, amount);", "_pay(to, amount); credits[msg.sender] = 0;"),
  ],
  "claimTip pays first and deletes the tip later": [
    tips("delete openTips[tipId];\n        emit TipClaimed", "emit TipClaimed"),
    tips("_pay(receiver, tip.amount);", "_pay(receiver, tip.amount); delete openTips[tipId];"),
  ],
  "refundTip pays first and deletes the tip later": [
    tips("delete openTips[tipId];\n        emit TipRefunded", "emit TipRefunded"),
    tips("_pay(to, tip.amount);", "_pay(to, tip.amount); delete openTips[tipId];"),
  ],
  "totalOwed changes only after the payment": [
    box("_totalOwed -= amount;"),
    box("require(paid, PaymentFailed(to));", "require(paid, PaymentFailed(to)); _totalOwed -= amount;"),
  ],

  // The signature forgets something. The contract and the signing code have the same mistake, so ordinary claims still
  // work, and only the test with the matching attack can notice it.
  "the signature doesn't name the receiver": [
    tips("Claim(uint256 tipId,address receiver)", "Claim(uint256 tipId)"),
    tips("CLAIM_TYPEHASH, tipId, receiver", "CLAIM_TYPEHASH, tipId"),
    signing('{ name: "receiver", type: "address" },'),
    signing("{ tipId, receiver })", "{ tipId })"),
  ],
  "the signature doesn't name the tip": [
    tips("Claim(uint256 tipId,address receiver)", "Claim(address receiver)"),
    tips("CLAIM_TYPEHASH, tipId, receiver", "CLAIM_TYPEHASH, receiver"),
    signing('{ name: "tipId", type: "uint256" },'),
    signing("{ tipId, receiver })", "{ receiver })"),
  ],
  "the signature doesn't name the chain": [
    tips(
      "_hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, tipId, receiver)))",
      hashWithDomain("string name,string version,address verifyingContract", "address(this)"),
    ),
    signing('version: "1", chainId,', 'version: "1",'),
  ],
  "the signature doesn't name the contract": [
    tips(
      "_hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, tipId, receiver)))",
      hashWithDomain("string name,string version,uint256 chainId", "block.chainid"),
    ),
    signing("chainId, verifyingContract: contract }", "chainId }"),
  ],
};
