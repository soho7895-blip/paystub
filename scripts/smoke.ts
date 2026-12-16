// End-to-end run on BNB testnet with the real Zama relayer:
// get test cUSDC, hire an employee at an encrypted salary, run payroll three times,
// prove income to a verifier, and check that each party can decrypt exactly what it should.
import { parseAbi, parseEther, parseEventLogs, type Address, type Hex } from 'viem';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet } from '@fhevm/sdk/chains';
import { artifact, confirm, explorerTx, publicClient, readDeployment, wallets, writeDeployment } from './lib.ts';

const SALARY = 4_200_000_000n; // 4,200.00 cUSDC (6 decimals)
const BAR = 3_000_000_000n; // income bar the employee proves against
const RUNS = 3;

const d = readDeployment();
if (!d.paystub) throw new Error('Deploy first: no Paystub address in deployments/bscTestnet.json');
const PAYSTUB = d.paystub as Address;
const { abi } = artifact();
const token = parseAbi([
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function wrap(address to, uint256 amount)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
]);
const erc20 = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

const { employer, employee, verifier } = wallets();
const tx: Record<string, Hex> = {};
console.log(
  `employer ${employer.account.address}\nemployee ${employee.account.address}\nverifier ${verifier.account.address}`,
);

setFhevmRuntimeConfig({ singleThread: true });
const fhevm = createFhevmClient({ publicClient: publicClient as any, chain: bscTestnet });
await fhevm.ready;
console.log('FHE client ready');

async function send(
  who: typeof employer,
  address: Address,
  fnAbi: readonly unknown[],
  functionName: string,
  args: unknown[],
  label: string,
) {
  const { request } = await publicClient.simulateContract({
    address,
    abi: fnAbi as any,
    functionName,
    args,
    account: who.account,
  } as any);
  const hash = await who.wallet.writeContract(request as any);
  tx[label] = hash;
  return confirm(hash, label);
}

async function encrypt(user: Address, value: bigint) {
  const out = await fhevm.encryptValue({
    value: { type: 'euint64', value },
    contractAddress: PAYSTUB,
    userAddress: user,
  });
  return { handle: out.encryptedValue as unknown as Hex, proof: out.inputProof as Hex };
}

async function decryptAs(who: typeof employer, contract: Address, handles: Hex[]) {
  const keys = await fhevm.generateTransportKeyPair();
  const permit = await fhevm.signLegacyDecryptionPermit({
    contractAddresses: [contract],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 3600,
    signerAddress: who.account.address,
    signer: who.wallet,
    transportKeyPair: keys,
  });
  const values = await fhevm.decryptValues({
    encryptedValues: handles,
    contractAddress: contract,
    transportKeyPair: keys,
    signedPermit: permit,
  });
  return values.map((v) => v.value as bigint | boolean);
}

// 1. gas for the employee, who sends one transaction
const empBal = await publicClient.getBalance({ address: employee.account.address });
if (empBal < parseEther('0.002')) {
  const hash = await employer.wallet.sendTransaction({ to: employee.account.address, value: parseEther('0.004') });
  tx.fundEmployee = hash;
  await confirm(hash, 'fund employee with tBNB');
}

// 2. test cUSDC for the employer
const need = SALARY * BigInt(RUNS);
await send(employer, d.underlying, erc20, 'mint', [employer.account.address, need], 'mint test USDC');
await send(employer, d.underlying, erc20, 'approve', [d.token, need], 'approve wrapper');
await send(employer, d.token, token, 'wrap', [employer.account.address, need], 'wrap into cUSDC');
await send(
  employer,
  d.token,
  token,
  'setOperator',
  [PAYSTUB, Math.floor(Date.now() / 1000) + 30 * 86400],
  'allow Paystub to pay',
);

// 3. company, hire, payroll
const created = await send(employer, PAYSTUB, abi, 'createCompany', ['Paystub Demo Co'], 'create company');
const [ev] = parseEventLogs({ abi: abi as any, logs: created.logs, eventName: 'CompanyCreated' }) as any[];
const companyId = ev.args.companyId as bigint;
const sal = await encrypt(employer.account.address, SALARY);
await send(
  employer,
  PAYSTUB,
  abi,
  'addEmployee',
  [companyId, employee.account.address, sal.handle, sal.proof],
  'hire at encrypted salary',
);
for (let i = 1; i <= RUNS; i++) await send(employer, PAYSTUB, abi, 'runPayroll', [companyId], `payroll run ${i}`);

// 4. income proof
const bar = await encrypt(employee.account.address, BAR);
const proved = await send(
  employee,
  PAYSTUB,
  abi,
  'proveIncome',
  [companyId, verifier.account.address, bar.handle, bar.proof, RUNS],
  'prove income',
);
const [pev] = parseEventLogs({ abi: abi as any, logs: proved.logs, eventName: 'IncomeProved' }) as any[];
const proofId = pev.args.proofId as bigint;

// 5. who can read what
const read = (fn: string, args: unknown[]) =>
  publicClient.readContract({ address: PAYSTUB, abi: abi as any, functionName: fn, args } as any);
const salaryH = (await read('salaryOf', [companyId, employee.account.address])) as Hex;
const totalH = (await read('lastRunTotal', [companyId])) as Hex;
const p = (await read('proof', [proofId])) as { threshold: Hex; result: Hex };
const balH = (await publicClient.readContract({
  address: d.token,
  abi: token,
  functionName: 'confidentialBalanceOf',
  args: [employee.account.address],
})) as Hex;

const checks: Record<string, unknown> = {};
const expect = (name: string, got: unknown, want: unknown) => {
  const ok = got === want;
  checks[name] = { got: String(got), want: String(want), ok };
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${got} (want ${want})`);
  if (!ok) process.exitCode = 1;
};

const [empSalary] = await decryptAs(employee, PAYSTUB, [salaryH]);
expect('employee reads own salary', empSalary, SALARY);
const [empBalance] = await decryptAs(employee, d.token, [balH]);
expect('employee cUSDC balance after 3 runs', empBalance, SALARY * BigInt(RUNS));
const [total] = await decryptAs(employer, PAYSTUB, [totalH]);
expect('employer reads last payroll total', total, SALARY);
const [result, threshold] = await decryptAs(verifier, PAYSTUB, [p.result, p.threshold]);
expect('verifier reads proof result', result, true);
expect('verifier reads the bar', threshold, BAR);
let leaked = 'refused';
try {
  await decryptAs(verifier, PAYSTUB, [salaryH]);
  leaked = 'DECRYPTED';
} catch {}
expect('verifier cannot read the salary', leaked, 'refused');

d.smoke = {
  ranAt: new Date().toISOString(),
  companyId: companyId.toString(),
  proofId: proofId.toString(),
  employer: employer.account.address,
  employee: employee.account.address,
  verifier: verifier.account.address,
  tx: Object.fromEntries(Object.entries(tx).map(([k, h]) => [k, explorerTx(h)])),
  checks,
};
writeDeployment(d);
console.log(process.exitCode ? 'SMOKE FAILED' : 'SMOKE PASSED');
