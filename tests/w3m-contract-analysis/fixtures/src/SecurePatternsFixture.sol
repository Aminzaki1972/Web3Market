// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// Safe counterparts for common authorization and tx.origin patterns.
// Test-only fixture; not a deployed Web3Market contract.
contract SecurePatternsFixture {
    address public immutable owner;
    mapping(address => uint256) public values;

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

    // Uses the immediate caller rather than tx.origin.
    function isOwnerCaller() external view returns (bool) {
        return msg.sender == owner;
    }
}
