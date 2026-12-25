# Paystub

**Confidential payroll on BNB Chain, with private proof of income.** Built on Zama FHE for the BNB Privacy Hackathon (Zama track: Confidential Onchain Finance).

Companies can pay salaries in stablecoins on chain today, but every salary becomes public the moment it lands: coworkers, competitors and strangers can read it from a block explorer. Paystub keeps the amounts encrypted end to end. The employer and the employee see the salary. Nobody else does.

Paid on chain, the employee also gets something a bank transfer never gave them: a payslip history they can prove things about without showing it. A landlord or lender can ask "did each of your last 3 paychecks clear 3,000?" and learn **yes or no**, and nothing else.

- **Live demo:** https://soho7895-blip.github.io/paystub/ (BNB testnet)
- **Contract:** see [`deployments/bscTestnet.json`](deployments/bscTestnet.json). If the page says "not deployed", connect a wallet and press **Deploy Paystub**: it deploys from your own wallet, no server key involved
- **Walkthrough video:** https://youtu.be/ufecI5kKy7c (2:27). It replays a real run of the contracts on Hardhat's FHE mock (see [`demo/trace.ts`](demo/trace.ts)), so every handle, total and yes/no on screen comes from the contract
- **Token:** Zama's confidential `cUSDCMock` on BNB testnet ([ERC-7984](https://eips.ethereum.org/EIPS/eip-7984) wrapper around a mock USDC)

## How it works

```
Employer                     Paystub contract                       Employee           Landlord / lender
   │ encrypt salary in browser     │                                    │                     │
   ├── addEmployee(enc salary) ───▶│ store euint64, ACL: employer+emp   │                     │
   ├── setOperator(Paystub) on cUSDC                                    │                     │
   ├── runPayroll() ──────────────▶│ for each employee:                 │                     │
   │                               │   cUSDC.confidentialTransferFrom ─▶│ balance (encrypted) │
   │                               │   store payslip = amount moved     │                     │
   │◀── total (encrypted, only you)│                                    │                     │
   │                               │◀── proveIncome(verifier, enc bar, last N runs)            │
   │                               │   result = AND(payslip_i ≥ bar)    │                     │
   │                               │   ACL: employee + verifier ───────────────────────────────▶ yes / no
```

1. **Hire.** The employer types a salary; the browser encrypts it with the Zama SDK before it is sent. The contract stores it as an `euint64` that only the employer and that employee may decrypt.
2. **Pay.** The employer lets Paystub move their cUSDC once (`setOperator`), then calls `runPayroll`. For each employee the contract moves the encrypted salary with `confidentialTransferFrom`. It records what actually moved, so a payslip is never wrong: if the employer is short, the transfer moves 0 and the payslip says 0.
3. **See your pay.** The employee signs one decryption permit and reads their salary, payslips and cUSDC balance in the browser. The relayer only ever sees ciphertext re-encrypted to the user's key.
4. **Prove income.** The employee encrypts a bar (for example 3,000) and picks how many recent paychecks to check (1 to 6). The contract computes `payslip ≥ bar` for each, ANDs the results, and grants the encrypted yes/no and the bar to exactly one verifier address.
5. **Check.** The verifier decrypts the result and the bar. They also see, in the clear, which company paid, how many paychecks were checked, when the proof was made and whether the employee still works there.

## Who can decrypt what

| Value                   | Employer | Employee | Verifier | Anyone else |
| ----------------------- | :------: | :------: | :------: | :---------: |
| Salary                  |    ✓     | ✓ (own)  |    –     |      –      |
| Each payslip amount     |    ✓     | ✓ (own)  |    –     |      –      |
| Payroll total for a run |    ✓     |    –     |    –     |      –      |
| cUSDC balances          |   own    |   own    |   own    |      –      |
| Income bar in a proof   |    –     |    ✓     |    ✓     |      –      |
| Proof result (yes / no) |    –     |    ✓     |    ✓     |      –      |

**Public on purpose:** company names, which wallets a company employs, how many payroll runs happened and when, and that an employee sent a proof to a verifier. These are needed to route payments and proofs. The [roadmap](#path-to-mainnet) covers hiding them.

## Design notes and limits

- **Batching.** One `runPayroll` pays up to 12 people in a single transaction: 9.8M gas and 9.0M HCU (limit 20M), depth 2.8M (limit 5M), measured in the tests. Larger companies would page through staff; the cap is a constant (`MAX_STAFF`).
- **Short funds pay 0, not a revert.** ERC-7984 transfers move 0 instead of reverting when the balance is low, because a revert would leak the balance. Paystub stores the amount that actually moved, so a short paycheck shows as 0 and fails any income proof that covers it. Employer and employee both see it.
- **The bar is chosen by the employee**, so the verifier cannot binary-search the salary on chain: each proof costs the employee a transaction and is visible to them. A verifier who wants many bars has to ask the employee many times.
- **Run total.** Only the employer can decrypt it. With exactly one employee the total equals that salary, which the employer knows anyway.
- **Mocks.** `cUSDCMock` and `USDCMock` are Zama's testnet tokens; `contracts/mocks/MockConfidentialUSD.sol` is used only by the local tests.

## Run it

Requires Node 22.18 or later.

```bash
npm install
npx hardhat build
npx hardhat test          # 12 tests on a local FHE mock, including HCU limits
npm run web:build         # bundles the demo into web/dist
npm run web:serve
```

Deploy to BNB testnet (fund the key with tBNB from the [BNB Chain faucet](https://www.bnbchain.org/en/testnet-faucet) first):

```bash
export DEPLOYER_KEY=0x...            # testnet-only key
npm run deploy:bscTestnet            # writes deployments/bscTestnet.json
npm run smoke:bscTestnet             # full run with the real Zama relayer
```

`smoke:bscTestnet` gets test cUSDC, hires a demo employee at 4,200, runs payroll three times, sends an income proof against a 3,000 bar, and checks that the employee, employer and verifier each decrypt what they should and that the verifier is refused the salary. The results and explorer links are stored under `smoke` in the deployment file.

Or deploy without any key on a server: open the demo page, connect a wallet that holds tBNB, and press **Deploy Paystub**. The page remembers the new address in that browser; copy it into `deployments/bscTestnet.json` to make it the default for everyone.

Record the demo trace that the walkthrough video is built from:

```bash
npx hardhat test nodejs demo/trace.ts   # writes demo/trace.json: handles, gas, and who can decrypt what
```

CI (`.github/workflows/ci.yml`) runs the tests on every push, deploys and smoke-tests on `main` when the `DEPLOYER_KEY` secret is set, and publishes the demo to GitHub Pages.

## Try the demo

1. Connect a wallet on BNB testnet with a little tBNB. If no contract is deployed yet, press **Deploy Paystub** first.
2. **Mint and wrap** test cUSDC, then **Allow Paystub to run payroll**.
3. Employer tab: create a company, hire a second wallet at a salary, **Run payroll**.
4. Switch to the second wallet. Employee tab: **Show my pay**, then send a proof to a third wallet.
5. Switch to the third wallet. Landlord tab: **Check proofs**.

## Path to mainnet

- Swap the token address for production cUSDT on BNB Chain; nothing else in the contract changes.
- Page payroll over staff for companies above 12 people.
- Hide the employer–employee link with per-company stealth addresses, and let proofs go to a verifier's one-time address.
- Verifier-requested proofs: the landlord posts an encrypted bar, the employee answers it, so the bar is private to both.
- Payroll schedules and approvals for teams with more than one signer (Safe module).

## Layout

```
contracts/Paystub.sol      payroll, payslips, income proofs
contracts/mocks/           local-only confidential token for tests
test/Paystub.ts            12 tests on the Hardhat FHE mock
scripts/                   BNB testnet deploy and end-to-end check
demo/trace.ts              records a full run on the FHE mock for the walkthrough video
web/                       demo app (viem + @fhevm/sdk, no framework)
deployments/bscTestnet.json  addresses, tx links, smoke results
```

## License

MIT for Paystub. The Hardhat scaffold comes from [zama-ai/fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template) (BSD 3-Clause Clear).
