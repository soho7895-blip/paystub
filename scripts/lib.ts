// Shared helpers for the BNB testnet scripts. Run with Node 22.18+ (built-in TypeScript).
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  concat,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const RPC = process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com';
export const DEPLOYMENT_FILE = new URL('../deployments/bscTestnet.json', import.meta.url);

export const chain = defineChain({
  id: 97,
  name: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
  blockExplorers: { default: { name: 'BscScan', url: 'https://testnet.bscscan.com' } },
});

export const publicClient = createPublicClient({ chain, transport: http(RPC) });

export function deployerKey(): Hex {
  const k = process.env.DEPLOYER_KEY;
  if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error('Set DEPLOYER_KEY to a 0x-prefixed testnet private key');
  return k as Hex;
}

/** Wallets for the demo roles. Employee and verifier keys are derived from the deployer key, so they are stable. */
export function wallets() {
  const root = deployerKey();
  const derive = (label: string) => keccak256(concat([root, toHex(label)]));
  const make = (key: Hex) => {
    const account = privateKeyToAccount(key);
    return { account, wallet: createWalletClient({ account, chain, transport: http(RPC) }) };
  };
  return {
    employer: make(root),
    employee: make(derive('paystub-demo-employee')),
    verifier: make(derive('paystub-demo-verifier')),
  };
}

export type Deployment = {
  chainId: number;
  paystub: Address | '';
  token: Address;
  underlying: Address;
  deployTx: Hex | '';
  smoke: Record<string, unknown>;
};

export const readDeployment = (): Deployment => JSON.parse(readFileSync(DEPLOYMENT_FILE, 'utf8'));
export const writeDeployment = (d: Deployment) => writeFileSync(DEPLOYMENT_FILE, JSON.stringify(d, null, 2) + '\n');

export const artifact = () =>
  JSON.parse(readFileSync(new URL('../artifacts/contracts/Paystub.sol/Paystub.json', import.meta.url), 'utf8')) as {
    abi: readonly unknown[];
    bytecode: Hex;
  };

export const explorerTx = (h: Hex) => `${chain.blockExplorers.default.url}/tx/${h}`;

export async function confirm(hash: Hex, what: string) {
  const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== 'success') throw new Error(`${what} failed: ${explorerTx(hash)}`);
  console.log(`  ✓ ${what}  ${explorerTx(hash)}  (gas ${r.gasUsed})`);
  return r;
}
