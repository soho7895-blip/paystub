import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet as fhevmBscTestnet } from '@fhevm/sdk/chains';
import paystubAbi from './paystub.abi.json';
import paystubCode from './paystub.bytecode.json';
import deployment from '../../deployments/bscTestnet.json';

export const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com';

export const bscTestnet = defineChain({
  id: 97,
  name: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'BscScan', url: 'https://testnet.bscscan.com' } },
  testnet: true,
});

/** A contract deployed from this page before the build caught up is remembered in this browser. */
function savedPaystub(): string {
  try {
    const v = localStorage.getItem('paystub') ?? '';
    return /^0x[0-9a-fA-F]{40}$/.test(v) ? v : '';
  } catch {
    return '';
  }
}

export const ADDR = {
  paystub: (deployment.paystub || savedPaystub()) as Address,
  token: deployment.token as Address,
  underlying: deployment.underlying as Address,
};

export const PAYSTUB_ABI = paystubAbi as readonly unknown[];
export const PAYSTUB_BYTECODE = paystubCode.bytecode as Hex;

export const TOKEN_ABI = parseAbi([
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function wrap(address to, uint256 amount)',
  'function decimals() view returns (uint8)',
]);

export const ERC20_ABI = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
]);

export const DECIMALS = 6;

export function toUnits(text: string): bigint {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{0,6})?$/.test(clean)) throw new Error(`"${text}" is not an amount`);
  const [whole, frac = ''] = clean.split('.');
  return BigInt(whole) * 10n ** BigInt(DECIMALS) + BigInt((frac + '000000').slice(0, DECIMALS));
}

export function fromUnits(v: bigint): string {
  const whole = v / 10n ** BigInt(DECIMALS);
  const frac = (v % 10n ** BigInt(DECIMALS)).toString().padStart(DECIMALS, '0').slice(0, 2);
  return `${whole.toLocaleString('en-US')}.${frac}`;
}

export const ZERO_HANDLE = ('0x' + '0'.repeat(64)) as Hex;

type Fhevm = ReturnType<typeof createFhevmClient>;

export class Session {
  publicClient: PublicClient;
  wallet!: WalletClient;
  account!: Address;
  private fhevm?: Fhevm;
  private fhevmReady?: Promise<Fhevm>;
  private permit?: { keys: unknown; signed: unknown; expires: number };

  constructor() {
    this.publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) }) as PublicClient;
  }

  async connect(): Promise<Address> {
    const eth = (window as any).ethereum;
    if (!eth) throw new Error('No browser wallet found. Install MetaMask or Rabby and reload.');
    const [account] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
    const switchChain = () => eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] });
    try {
      await switchChain();
    } catch (err: any) {
      // A user who rejects stays rejected. Any other error (4902, or Rabby's "Unrecognized chain ID") means the wallet
      // doesn't know BNB testnet yet, so add it and switch again.
      if (err?.code === 4001) throw err;
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x61',
            chainName: 'BNB Smart Chain Testnet',
            nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
            rpcUrls: [RPC_URL],
            blockExplorerUrls: ['https://testnet.bscscan.com'],
          },
        ],
      });
      await switchChain().catch(() => {});
    }
    this.wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(eth) });
    this.account = account;
    this.permit = undefined;
    eth.on?.('accountsChanged', () => location.reload());
    eth.on?.('chainChanged', () => location.reload());
    return account;
  }

  /** Loads the FHE runtime once. The WASM is embedded in the bundle, so no special headers are needed. */
  client(): Promise<Fhevm> {
    if (!this.fhevmReady) {
      this.fhevmReady = (async () => {
        setFhevmRuntimeConfig({ wasmAssetLoadMode: 'embedded-base64', singleThread: true } as any);
        const c = createFhevmClient({ publicClient: this.publicClient as any, chain: fhevmBscTestnet });
        await (c as any).ready;
        this.fhevm = c;
        return c;
      })();
    }
    return this.fhevmReady;
  }

  async encrypt64(contract: Address, value: bigint): Promise<{ handle: Hex; proof: Hex }> {
    const c: any = await this.client();
    const out = await c.encryptValue({
      value: { type: 'euint64', value },
      contractAddress: contract,
      userAddress: this.account,
    });
    const handle = out.encryptedValue as Hex;
    return { handle, proof: out.inputProof as Hex };
  }

  /** One signature covers both contracts for a day. */
  private async ensurePermit() {
    const now = Math.floor(Date.now() / 1000);
    if (this.permit && this.permit.expires > now + 60) return this.permit;
    const c: any = await this.client();
    const keys = await c.generateTransportKeyPair();
    const duration = 24 * 3600;
    const signed = await c.signLegacyDecryptionPermit({
      contractAddresses: [ADDR.paystub, ADDR.token],
      startTimestamp: now,
      durationSeconds: duration,
      signerAddress: this.account,
      signer: this.wallet,
      transportKeyPair: keys,
    });
    this.permit = { keys, signed, expires: now + duration };
    return this.permit;
  }

  /** Decrypts handles that live on one contract. Returns bigint or boolean per handle; zero handles come back as 0n. */
  async decrypt(contract: Address, handles: Hex[]): Promise<(bigint | boolean)[]> {
    const live = handles.filter((h) => h !== ZERO_HANDLE);
    const results = new Map<string, bigint | boolean>();
    if (live.length) {
      const c: any = await this.client();
      const p = await this.ensurePermit();
      const values = await c.decryptValues({
        encryptedValues: live,
        contractAddress: contract,
        transportKeyPair: p.keys,
        signedPermit: p.signed,
      });
      live.forEach((h, i) => {
        const v = values[i]?.value;
        results.set(h, typeof v === 'boolean' ? v : BigInt(v));
      });
    }
    return handles.map((h) => (h === ZERO_HANDLE ? 0n : results.get(h)!));
  }

  async send(address: Address, abi: readonly unknown[], functionName: string, args: unknown[]): Promise<Hex> {
    const { request } = await this.publicClient.simulateContract({
      address,
      abi: abi as any,
      functionName,
      args,
      account: this.account,
    } as any);
    const hash = await this.wallet.writeContract(request as any);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction failed: ${hash}`);
    return hash;
  }

  read<T = any>(address: Address, abi: readonly unknown[], functionName: string, args: unknown[] = []): Promise<T> {
    return this.publicClient.readContract({ address, abi: abi as any, functionName, args } as any) as Promise<T>;
  }
}
