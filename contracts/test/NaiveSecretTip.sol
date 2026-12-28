// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @dev The obvious design for a claim link, and why it is NOT used here: the contract stores the hash of a secret, and
/// whoever shows the secret gets the money. The claim itself makes the secret public before it is executed, so
/// anybody can copy it with another receiver and a higher fee. Only for the test that shows this theft.
contract NaiveSecretTip {
    mapping(bytes32 secretHash => uint256 amount) public tips;

    function tip(bytes32 secretHash) external payable {
        tips[secretHash] += msg.value;
    }

    function claim(bytes32 secret, address receiver) external {
        bytes32 secretHash = keccak256(abi.encode(secret));
        uint256 amount = tips[secretHash];
        require(amount > 0, "nothing here");
        tips[secretHash] = 0;
        (bool paid, ) = receiver.call{value: amount}("");
        require(paid, "payment failed");
    }
}
