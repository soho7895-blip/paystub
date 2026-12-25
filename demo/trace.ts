// Runs the full Paystub story on Hardhat's FHE mock and writes what each party can see to demo/trace.json.
// Used to make the walkthrough video from a real run instead of made-up numbers.
// Run: npx hardhat test nodejs demo/trace.ts
import { writeFileSync } from 'node:fs';
import { it } from 'node:test';

import { network } from 'hardhat';

const USD = (n: number) => BigInt(Math.round(n * 1_000_000));
const fmt = (v: bigint) => (Number(v) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2 });

void it('records a demo trace', async function () {
  const { fhevm, viem } = await network.create();
  const [boss, alice, bob, landlord, stranger] = await viem.getWalletClients();
  const pc = await viem.getPublicClient();
  const token = await viem.deployContract('MockConfidentialUSD');
  const paystub = await viem.deployContract('Paystub', [token.address]);
  const steps: Record<string, unknown>[] = [];
  const who = {
    employer: boss.account.address,
    alice: alice.account.address,
    bob: bob.account.address,
    landlord: landlord.account.address,
  };

  const dec = (h: `0x${string}`, c: `0x${string}`, u: typeof boss) =>
    fhevm.helpers.decryptUint64({ euint64: h, contractAddress: c, userAddress: u.account.address });
  const tryDec = async (h: `0x${string}`, c: `0x${string}`, u: typeof boss) => {
    try {
      return fmt(await dec(h, c, u));
    } catch {
      return 'denied';
    }
  };
  const txInput = async (hash: `0x${string}`) => {
    const tx = await pc.getTransaction({ hash });
    const r = await pc.waitForTransactionReceipt({ hash });
    return { hash, input: tx.input, gasUsed: r.gasUsed.toString(), logs: r.logs.map((l) => l.topics.concat(l.data)) };
  };

  await token.write.mint([boss.account.address, USD(100_000)]);
  const until = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);
  await token.write.setOperator([paystub.address, Number(until)], { account: boss.account });
  await paystub.write.createCompany(['Acme Bakery'], { account: boss.account });

  for (const [w, pay] of [
    [alice, 4200],
    [bob, 3100],
  ] as const) {
    const e = await fhevm.helpers.encryptUint64({
      value: USD(pay),
      contractAddress: paystub.address,
      userAddress: boss.account.address,
    });
    const hash = await paystub.write.addEmployee([0n, w.account.address, e.externalEuint64, e.inputProof], {
      account: boss.account,
    });
    const h = await paystub.read.salaryOf([0n, w.account.address]);
    steps.push({
      step: 'hire',
      employee: w === alice ? 'Alice' : 'Bob',
      plain: fmt(USD(pay)),
      tx: await txInput(hash),
      handle: h,
      employerSees: await tryDec(h, paystub.address, boss),
      employeeSees: await tryDec(h, paystub.address, w),
      coworkerSees: await tryDec(h, paystub.address, w === alice ? bob : alice),
      strangerSees: await tryDec(h, paystub.address, stranger),
    });
  }

  const runHash = await paystub.write.runPayroll([0n], { account: boss.account });
  const total = await paystub.read.lastRunTotal([0n]);
  const [, , slipA] = await paystub.read.payslip([0n, alice.account.address, 0n]);
  steps.push({
    step: 'payroll',
    tx: await txInput(runHash),
    totalHandle: total,
    totalEmployer: await tryDec(total, paystub.address, boss),
    totalAlice: await tryDec(total, paystub.address, alice),
    payslipHandle: slipA,
    payslipAlice: await tryDec(slipA, paystub.address, alice),
    payslipBob: await tryDec(slipA, paystub.address, bob),
    payslipStranger: await tryDec(slipA, paystub.address, stranger),
  });

  for (const bar of [3000, 5000]) {
    const e = await fhevm.helpers.encryptUint64({
      value: USD(bar),
      contractAddress: paystub.address,
      userAddress: alice.account.address,
    });
    const hash = await paystub.write.proveIncome([0n, landlord.account.address, e.externalEuint64, e.inputProof, 1], {
      account: alice.account,
    });
    const p = await paystub.read.proof([(await paystub.read.proofCount()) - 1n]);
    const res = (u: typeof boss) =>
      fhevm.helpers
        .decryptBool({ ebool: p.result, contractAddress: paystub.address, userAddress: u.account.address })
        .then(
          (b: boolean) => (b ? 'Yes' : 'No'),
          () => 'denied',
        );
    steps.push({
      step: 'proof',
      bar: fmt(USD(bar)),
      tx: await txInput(hash),
      resultHandle: p.result,
      landlordSees: await res(landlord),
      landlordSalary: await tryDec(await paystub.read.salaryOf([0n, alice.account.address]), paystub.address, landlord),
      employerSees: await res(boss),
      strangerSees: await res(stranger),
    });
  }

  writeFileSync(
    new URL('./trace.json', import.meta.url),
    JSON.stringify({ who, paystub: paystub.address, steps }, null, 2),
  );
});
