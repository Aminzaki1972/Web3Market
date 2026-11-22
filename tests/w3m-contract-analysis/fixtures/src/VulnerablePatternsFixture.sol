// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// INTENTIONALLY VULNERABLE TEST FIXTURE.
// Never deploy this contract. It exists only to compare static analyzers.
contract VulnerablePatternsFixture {
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    // Deliberate missing access control: anyone can replace the owner.
    function setOwner(address newOwner) external {
        owner = newOwner;
    }

    // Deliberate tx.origin authorization pattern.
    function originOnly() external view returns (bool) {
        return tx.origin == owner;
    }

    // Deliberate unchecked low-level delegatecall result.
    function unsafeDelegate(address target, bytes calldata data) external {
        target.delegatecall(data);
    }
}
