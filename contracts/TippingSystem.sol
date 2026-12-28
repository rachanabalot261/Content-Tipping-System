// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {CashBox} from "./CashBox.sol";

/// @title Content Tipping System
/// @notice Tips in Ether for the creators of content. There are two ways to tip:
///
/// 1. The creator has an address. `sendTip` adds the tip to the creator's credit, and the creator takes the
///    money out with `withdraw`.
/// 2. The creator has no wallet yet. The tipper makes a one-time key pair on their own computer, puts the address
///    of this key into the tip (`sendTipByLink`) and sends the private key to the creator by any channel. With
///    this key the creator signs where the money shall go (`claimTip`). If nobody claims the tip before its
///    deadline, the tipper takes the money back (`refundTip`).
///
/// Nobody is in charge: there is no owner, no fee, no pause and no upgrade.
///
/// @dev Every function that pays keeps the same order: check, change the books, pay (checks-effects-interactions).
/// When the receiver gets control, the books already say that the money is gone, so it is useless to call back.
/// There is no `receive` function: Ether that arrives without a tip is refused.
contract TippingSystem is CashBox, EIP712 {
    /// @dev A tip that waits for its claim. The entry exists exactly as long as the contract holds the money.
    struct OpenTip {
        address tipper; // may take the money back after the deadline
        uint64 deadline; // last second in which the tip can be claimed (Unix time)
        address claimKey; // address of the one-time key
        uint256 amount; // in wei, never 0
    }

    /// @notice A deadline can't be further away than this. The limit catches a common slip: a deadline in
    /// milliseconds, as JavaScript counts, would lock the money for more than 50,000 years.
    uint256 public constant MAX_CLAIM_PERIOD = 365 days;

    /// @dev What the one-time key signs. EIP-712 adds the chain id and the address of this contract.
    bytes32 private constant CLAIM_TYPEHASH = keccak256("Claim(uint256 tipId,address receiver)");

    /// @notice What a creator can withdraw, in wei.
    mapping(address creator => uint256 amount) public credits;

    /// @notice The tips that wait for their claim.
    mapping(uint256 tipId => OpenTip tip) public openTips;

    /// @notice The number that the next tip gets.
    uint256 public nextTipId = 1;

    event TipSent(
        uint256 indexed id,
        address indexed sender,
        address indexed receiver,
        string contentId,
        uint256 amount,
        string message
    );
    event TipSentByLink(
        uint256 indexed id,
        address indexed sender,
        address indexed claimKey,
        uint64 deadline,
        string contentId,
        uint256 amount,
        string message
    );
    event Withdrawn(address indexed creator, address indexed to, uint256 amount);
    event TipClaimed(uint256 indexed id, address indexed receiver, uint256 amount);
    event TipRefunded(uint256 indexed id, address indexed tipper, address indexed to, uint256 amount);

    error CannotTipYourself();
    error NothingToWithdraw();
    error InvalidClaimKey();
    error InvalidDeadline(uint64 deadline);
    error TipNotOpen(uint256 id); // never existed, or was already claimed or refunded
    error ClaimPeriodOver(uint64 deadline);
    error ClaimPeriodNotOver(uint64 deadline);
    error WrongSignature();
    error NotTheTipper();

    constructor() EIP712("Content Tipping System", "1") {}

    /// @notice Tip a creator who has an address. The money waits here until the creator withdraws it.
    /// @param contentId ID or URL of the content. Like the message it only goes to the event log.
    /// @param message Short message to the creator, can be empty.
    function sendTip(address creator, string calldata contentId, string calldata message)
        external
        payable
        returns (uint256 tipId)
    {
        require(creator != address(0) && creator != address(this), InvalidReceiver(creator));
        require(creator != msg.sender, CannotTipYourself()); // stops slips only: a second account gets around it

        _takeIn();
        tipId = nextTipId++;
        credits[creator] += msg.value;
        emit TipSent(tipId, msg.sender, creator, contentId, msg.value, message);
    }

    /// @notice Take out all tips that were sent to your address.
    /// @param to Where the money shall go. A contract that can't receive Ether can name another address here.
    function withdraw(address to) external {
        uint256 amount = credits[msg.sender];
        require(amount > 0, NothingToWithdraw());

        credits[msg.sender] = 0;
        emit Withdrawn(msg.sender, to, amount);
        _pay(to, amount);
    }

    /// @notice Tip a creator who has no wallet yet.
    /// @param claimKey Address of a new one-time key. Whoever has its private key can claim the tip.
    /// @param deadline Last second in which the tip can be claimed (Unix time in seconds).
    /// @param contentId ID or URL of the content.
    /// @param message Short message to the creator, can be empty.
    function sendTipByLink(address claimKey, uint64 deadline, string calldata contentId, string calldata message)
        external
        payable
        returns (uint256 tipId)
    {
        require(claimKey != address(0), InvalidClaimKey());
        require(
            deadline > block.timestamp && deadline <= block.timestamp + MAX_CLAIM_PERIOD,
            InvalidDeadline(deadline)
        );

        _takeIn();
        tipId = nextTipId++;
        openTips[tipId] = OpenTip({tipper: msg.sender, deadline: deadline, claimKey: claimKey, amount: msg.value});
        emit TipSentByLink(tipId, msg.sender, claimKey, deadline, contentId, msg.value, message);
    }

    /// @notice Pay out a tip that was sent by link. Anybody may send this transaction: the signature says who gets
    /// the money. So the creator needs no Ether for gas, and somebody who copies the claim can't redirect it.
    /// @param receiver Where the money shall go.
    /// @param signature Signature of the one-time key over (chain id, this contract, tipId, receiver).
    function claimTip(uint256 tipId, address receiver, bytes calldata signature) external {
        OpenTip memory tip = openTips[tipId];
        require(tip.amount > 0, TipNotOpen(tipId));
        require(block.timestamp <= tip.deadline, ClaimPeriodOver(tip.deadline));

        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, tipId, receiver)));
        require(ECDSA.recoverCalldata(digest, signature) == tip.claimKey, WrongSignature());

        delete openTips[tipId];
        emit TipClaimed(tipId, receiver, tip.amount);
        _pay(receiver, tip.amount);
    }

    /// @notice Take your tip back when nobody has claimed it before the deadline.
    /// @param to Where the money shall go.
    function refundTip(uint256 tipId, address to) external {
        OpenTip memory tip = openTips[tipId];
        require(tip.amount > 0, TipNotOpen(tipId));
        require(msg.sender == tip.tipper, NotTheTipper());
        require(block.timestamp > tip.deadline, ClaimPeriodNotOver(tip.deadline));

        delete openTips[tipId];
        emit TipRefunded(tipId, msg.sender, to, tip.amount);
        _pay(to, tip.amount);
    }
}
