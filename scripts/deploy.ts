// Deploys Paystub to BNB testnet against Zama's cUSDC mock and records the address.
// Skips the deploy if deployments/bscTestnet.json already has a contract with code, unless FORCE_DEPLOY=1.
import { formatEther } from 'viem';
import { artifact, confirm, publicClient, readDeployment, wallets, writeDeployment } from './lib.ts';

const d = readDeployment();
const { employer } = wallets();
console.log(`Deployer ${employer.account.address}`);
const bal = await publicClient.getBalance({ address: employer.account.address });
console.log(`Balance ${formatEther(bal)} tBNB`);
if (bal === 0n) throw new Error('The deployer has no tBNB. Fund it from https://www.bnbchain.org/en/testnet-faucet');

if (d.paystub && process.env.FORCE_DEPLOY !== '1') {
  const code = await publicClient.getCode({ address: d.paystub });
  if (code && code !== '0x') {
    console.log(`Already deployed at ${d.paystub}; set FORCE_DEPLOY=1 to replace it.`);
    process.exit(0);
  }
}

const { abi, bytecode } = artifact();
const hash = await employer.wallet.deployContract({ abi, bytecode, args: [d.token] });
const receipt = await confirm(hash, 'deploy Paystub');
d.paystub = receipt.contractAddress!;
d.deployTx = hash;
d.smoke = {};
writeDeployment(d);
console.log(`Paystub at ${d.paystub}`);
