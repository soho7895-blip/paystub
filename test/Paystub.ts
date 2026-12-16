import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { zeroHash } from 'viem';

const USD = (n: number) => BigInt(Math.round(n * 1_000_000)); // 6 decimals, like cUSDC

void describe('Paystub', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [boss, alice, bob, landlord, stranger] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  type Wallet = typeof boss;
  type Contracts = Awaited<ReturnType<typeof setup>>;

  async function setup(fund = USD(100_000)) {
    const token = await viem.deployContract('MockConfidentialUSD');
    const paystub = await viem.deployContract('Paystub', [token.address]);
    await token.write.mint([boss.account.address, fund]);
    const until = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);
    await token.write.setOperator([paystub.address, Number(until)], { account: boss.account });
    await paystub.write.createCompany(['Acme Bakery'], { account: boss.account });
    return { token, paystub };
  }

  async function enc(value: bigint, contractAddress: `0x${string}`, userAddress: `0x${string}`) {
    return fhevm.helpers.encryptUint64({ value, contractAddress, userAddress });
  }

  async function hire(paystub: Contracts['paystub'], who: Wallet, salary: bigint, companyId = 0n) {
    const e = await enc(salary, paystub.address, boss.account.address);
    await paystub.write.addEmployee([companyId, who.account.address, e.externalEuint64, e.inputProof], {
      account: boss.account,
    });
  }

  async function decrypt64(handle: `0x${string}`, contractAddress: `0x${string}`, user: Wallet) {
    return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress, userAddress: user.account.address });
  }

  async function balance(token: Contracts['token'], user: Wallet) {
    const h = await token.read.confidentialBalanceOf([user.account.address]);
    if (h === zeroHash) return 0n;
    return decrypt64(h, token.address, user);
  }

  async function proveIncome(
    paystub: Contracts['paystub'],
    who: Wallet,
    verifier: Wallet,
    threshold: bigint,
    runs: number,
  ) {
    const e = await enc(threshold, paystub.address, who.account.address);
    const hash = await paystub.write.proveIncome(
      [0n, verifier.account.address, e.externalEuint64, e.inputProof, runs],
      {
        account: who.account,
      },
    );
    await publicClient.waitForTransactionReceipt({ hash });
    const id = (await paystub.read.proofCount()) - 1n;
    return id;
  }

  void it('pays each employee their encrypted salary', async function () {
    const { token, paystub } = await setup();
    await hire(paystub, alice, USD(4200));
    await hire(paystub, bob, USD(3100));
    await paystub.write.runPayroll([0n], { account: boss.account });

    assert.equal(await balance(token, alice), USD(4200));
    assert.equal(await balance(token, bob), USD(3100));
    assert.equal(await balance(token, boss), USD(100_000 - 4200 - 3100));

    const [run, , amount] = await paystub.read.payslip([0n, alice.account.address, 0n]);
    assert.equal(run, 1n);
    assert.equal(await decrypt64(amount, paystub.address, alice), USD(4200));
    assert.equal(await decrypt64(await paystub.read.lastRunTotal([0n]), paystub.address, boss), USD(7300));
  });

  void it('lets only the employer and the employee read a salary', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(4200));
    const h = await paystub.read.salaryOf([0n, alice.account.address]);
    assert.equal(await decrypt64(h, paystub.address, alice), USD(4200));
    assert.equal(await decrypt64(h, paystub.address, boss), USD(4200));
    await assert.rejects(decrypt64(h, paystub.address, bob));
    await assert.rejects(decrypt64(h, paystub.address, stranger));
  });

  void it('keeps the run total away from employees', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(1000));
    await hire(paystub, bob, USD(2000));
    await paystub.write.runPayroll([0n], { account: boss.account });
    const total = await paystub.read.lastRunTotal([0n]);
    assert.equal(await decrypt64(total, paystub.address, boss), USD(3000));
    await assert.rejects(decrypt64(total, paystub.address, alice));
    await assert.rejects(decrypt64(total, paystub.address, bob));
  });

  void it('records a zero paycheck when the employer runs out of money', async function () {
    const { token, paystub } = await setup(USD(5000));
    await hire(paystub, alice, USD(4200));
    await hire(paystub, bob, USD(3100));
    await paystub.write.runPayroll([0n], { account: boss.account });
    assert.equal(await balance(token, alice), USD(4200));
    assert.equal(await balance(token, bob), 0n);
    const [, , amount] = await paystub.read.payslip([0n, bob.account.address, 0n]);
    assert.equal(await decrypt64(amount, paystub.address, bob), 0n);
  });

  void it('updates and removes employees', async function () {
    const { token, paystub } = await setup();
    await hire(paystub, alice, USD(1000));
    await hire(paystub, bob, USD(2000));
    const e = await enc(USD(1500), paystub.address, boss.account.address);
    await paystub.write.updateSalary([0n, alice.account.address, e.externalEuint64, e.inputProof], {
      account: boss.account,
    });
    await paystub.write.removeEmployee([0n, bob.account.address], { account: boss.account });
    assert.deepEqual(
      (await paystub.read.staffOf([0n])).map((a: string) => a.toLowerCase()),
      [alice.account.address.toLowerCase()],
    );
    await paystub.write.runPayroll([0n], { account: boss.account });
    assert.equal(await balance(token, alice), USD(1500));
    assert.equal(await balance(token, bob), 0n);
    // bob can be hired again later
    await hire(paystub, bob, USD(2500));
    assert.equal(await paystub.read.isEmployed([0n, bob.account.address]), true);
    assert.deepEqual(await paystub.read.companiesOfEmployee([bob.account.address]), [0n]);
  });

  void it('refuses payroll actions from anyone but the employer', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(1000));
    await assert.rejects(paystub.write.runPayroll([0n], { account: alice.account }), /NotEmployer/);
    await assert.rejects(
      paystub.write.removeEmployee([0n, alice.account.address], { account: stranger.account }),
      /NotEmployer/,
    );
    const e = await enc(USD(9999), paystub.address, stranger.account.address);
    await assert.rejects(
      paystub.write.addEmployee([0n, stranger.account.address, e.externalEuint64, e.inputProof], {
        account: stranger.account,
      }),
      /NotEmployer/,
    );
  });

  void it('refuses double hires and empty payrolls', async function () {
    const { paystub } = await setup();
    await assert.rejects(paystub.write.runPayroll([0n], { account: boss.account }), /NoStaff/);
    await hire(paystub, alice, USD(1000));
    await assert.rejects(hire(paystub, alice, USD(1000)), /AlreadyEmployed/);
  });

  void it('proves income above a bar to one verifier only', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(4200));
    for (let i = 0; i < 3; i++) await paystub.write.runPayroll([0n], { account: boss.account });

    const yes = await proveIncome(paystub, alice, landlord, USD(4000), 3);
    const p = await paystub.read.proof([yes]);
    assert.equal(p.employee.toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(p.runsChecked, 3);
    assert.equal(p.employedAtProof, true);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: p.result,
        contractAddress: paystub.address,
        userAddress: landlord.account.address,
      }),
      true,
    );
    // the verifier can read the bar, not the salary
    assert.equal(await decrypt64(p.threshold, paystub.address, landlord), USD(4000));
    await assert.rejects(
      decrypt64(await paystub.read.salaryOf([0n, alice.account.address]), paystub.address, landlord),
    );
    // nobody else can read the answer
    await assert.rejects(
      fhevm.helpers.decryptBool({
        ebool: p.result,
        contractAddress: paystub.address,
        userAddress: stranger.account.address,
      }),
    );
    // the employer cannot read the answer or the bar either
    await assert.rejects(
      fhevm.helpers.decryptBool({
        ebool: p.result,
        contractAddress: paystub.address,
        userAddress: boss.account.address,
      }),
    );
    await assert.rejects(decrypt64(p.threshold, paystub.address, boss));

    const no = await proveIncome(paystub, alice, landlord, USD(5000), 2);
    const q = await paystub.read.proof([no]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: q.result,
        contractAddress: paystub.address,
        userAddress: landlord.account.address,
      }),
      false,
    );
    assert.deepEqual(await paystub.read.proofsForVerifier([landlord.account.address]), [0n, 1n]);
    assert.deepEqual(await paystub.read.proofsByEmployee([alice.account.address]), [0n, 1n]);
  });

  void it('fails an income proof when one recent paycheck was short', async function () {
    const { token, paystub } = await setup(USD(4200 * 2));
    await hire(paystub, alice, USD(4200));
    await paystub.write.runPayroll([0n], { account: boss.account });
    await paystub.write.runPayroll([0n], { account: boss.account });
    await paystub.write.runPayroll([0n], { account: boss.account }); // employer is out of money: pays 0
    const id = await proveIncome(paystub, alice, landlord, USD(4000), 3);
    const p = await paystub.read.proof([id]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: p.result,
        contractAddress: paystub.address,
        userAddress: landlord.account.address,
      }),
      false,
    );
    // looking only at the two good months passes
    await token.write.mint([boss.account.address, USD(4200)]);
    await paystub.write.runPayroll([0n], { account: boss.account });
    const id2 = await proveIncome(paystub, alice, landlord, USD(4000), 1);
    const p2 = await paystub.read.proof([id2]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: p2.result,
        contractAddress: paystub.address,
        userAddress: landlord.account.address,
      }),
      true,
    );
  });

  void it('checks income proof inputs', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(4200));
    await paystub.write.runPayroll([0n], { account: boss.account });
    await assert.rejects(proveIncome(paystub, alice, landlord, USD(1), 2), /NotEnoughPaychecks/);
    await assert.rejects(proveIncome(paystub, alice, landlord, USD(1), 0), /BadRunCount/);
    await assert.rejects(proveIncome(paystub, alice, landlord, USD(1), 7), /BadRunCount/);
    await assert.rejects(proveIncome(paystub, alice, alice, USD(1), 1), /BadAddress/);
    await assert.rejects(proveIncome(paystub, stranger, landlord, USD(1), 1), /NotEnoughPaychecks/);
  });

  void it('stays inside the FHE compute limits with a full company', async function () {
    const token = await viem.deployContract('MockConfidentialUSD');
    const paystub = await viem.deployContract('Paystub', [token.address]);
    await token.write.mint([boss.account.address, USD(1_000_000)]);
    await token.write.setOperator([paystub.address, 2 ** 40], { account: boss.account });
    await paystub.write.createCompany(['Big Co'], { account: boss.account });
    const max = Number(await paystub.read.MAX_STAFF());
    for (let i = 0; i < max; i++) {
      const addr: `0x${string}` = `0x${(i + 1).toString(16).padStart(40, '0')}`;
      const e = await enc(USD(1000 + i), paystub.address, boss.account.address);
      await paystub.write.addEmployee([0n, addr, e.externalEuint64, e.inputProof], { account: boss.account });
    }
    const hash = await paystub.write.runPayroll([0n], { account: boss.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
    console.log(
      `    payroll for ${String(max)} staff: ${String(receipt.gasUsed)} gas, ${String(globalHCU)} HCU, depth ${String(maxHCUDepth)}`,
    );
    assert.ok(receipt.gasUsed < 16_777_216n);
    assert.ok(globalHCU <= 20_000_000);
    assert.ok(maxHCUDepth <= 5_000_000);

    await assert.rejects(hire(paystub, alice, USD(5000)), /TooManyStaff/);
  });

  void it('stays inside the FHE compute limits for the longest income proof', async function () {
    const { paystub } = await setup();
    await hire(paystub, alice, USD(4200));
    for (let i = 0; i < 6; i++) await paystub.write.runPayroll([0n], { account: boss.account });
    const e = await enc(USD(4000), paystub.address, alice.account.address);
    const hash = await paystub.write.proveIncome([0n, landlord.account.address, e.externalEuint64, e.inputProof, 6], {
      account: alice.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
    console.log(
      `    6-month income proof: ${String(receipt.gasUsed)} gas, ${String(globalHCU)} HCU, depth ${String(maxHCUDepth)}`,
    );
    assert.ok(globalHCU <= 20_000_000);
    assert.ok(maxHCUDepth <= 5_000_000);
  });
});
