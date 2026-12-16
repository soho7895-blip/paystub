import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

import paystubTasks from './tasks/index.js';

// Set SOLC_PATH to use a local solc binary when binaries.soliditylang.org can't be reached.
const solcPath = process.env.SOLC_PATH ? { path: process.env.SOLC_PATH } : {};

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin, paystubTasks],
  solidity: {
    profiles: {
      default: {
        version: '0.8.27',
        ...solcPath,
      },
      production: {
        version: '0.8.27',
        ...solcPath,
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: configVariable('BSC_TESTNET_RPC_URL'),
      accounts: [configVariable('DEPLOYER_KEY')],
    },
    sepolia: {
      type: 'http',
      chainType: 'l1',
      chainId: 11155111,
      url: configVariable('SEPOLIA_RPC_URL'),
      accounts: [configVariable('SEPOLIA_PRIVATE_KEY')],
    },
  },
  verify: {
    etherscan: {
      apiKey: configVariable('ETHERSCAN_API_KEY'),
    },
  },
});
