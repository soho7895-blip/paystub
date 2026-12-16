// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @notice Test-only confidential token with an open faucet. On BSC testnet Paystub uses
/// Zama's cUSDCMock instead; this contract only exists for local tests.
contract MockConfidentialUSD is ERC7984, ZamaMultiChainConfig {
    constructor() ERC7984("Mock Confidential USD", "mcUSD", "") {}

    function mint(address to, uint64 amount) external {
        _mint(to, FHE.asEuint64(amount));
    }
}
