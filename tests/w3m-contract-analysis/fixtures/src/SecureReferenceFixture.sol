// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// Intentionally safe reference fixture for analyzer false-positive checks.
// This is test code only and is not part of a deployed Web3Market contract.
contract SecureReferenceFixture {
    address public immutable owner;
    mapping(address => uint256) private values;

    error Unauthorized();

    constructor() {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function setValue(address account, uint256 value) external onlyOwner {
        values[account] = value;
    }

    function valueOf(address account) external view returns (uint256) {
        return values[account];
    }
}
