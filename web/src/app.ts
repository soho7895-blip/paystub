import { formatEther, isAddress, type Address, type Hex } from 'viem';
import {
  ADDR,
  ERC20_ABI,
  PAYSTUB_ABI,
  PAYSTUB_BYTECODE,
  TOKEN_ABI,
  Session,
  ZERO_HANDLE,
  bscTestnet,
  fromUnits,
  toUnits,
} from './chain';

const s = new Session();
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const txLink = (h: Hex) =>
  `<a href="${bscTestnet.blockExplorers.default.url}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>`;
const when = (t: bigint | number) => (Number(t) ? new Date(Number(t) * 1000).toLocaleString() : '—');

function log(html: string, kind: 'ok' | 'err' | 'info' = 'info') {
  const li = document.createElement('li');
  li.className = kind;
  li.innerHTML = `<time>${new Date().toLocaleTimeString()}</time> ${html}`;
  $('#log').prepend(li);
}

/** Wraps a button handler: disables the button, shows progress, logs errors in plain words. */
function action(btn: HTMLButtonElement, fn: () => Promise<void>) {
  btn.addEventListener('click', async () => {
    if (!s.account) return log('Connect your wallet first.', 'err');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Working…';
    try {
      await fn();
    } catch (e: any) {
      const msg = e?.shortMessage || e?.details || e?.message || String(e);
      log(esc(msg), 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function addressInput(sel: string): Address {
  const v = $<HTMLInputElement>(sel).value.trim();
  if (!isAddress(v)) throw new Error(`"${v}" is not a wallet address`);
  return v as Address;
}

function idInput(sel: string): bigint {
  const v = $<HTMLSelectElement | HTMLInputElement>(sel).value.trim();
  if (!/^\d+$/.test(v)) throw new Error('Pick a company first');
  return BigInt(v);
}

// ---------------------------------------------------------------- wallet

$('#connect').addEventListener('click', async () => {
  try {
    const a = await s.connect();
    $('#who').textContent = short(a);
    $('#connect').textContent = 'Connected';
    log(`Connected ${short(a)} on BNB testnet.`, 'ok');
    if (!ADDR.paystub) return await showGas();
    s.client().then(
      () => log('Encryption keys loaded.', 'ok'),
      (e) => log(`Could not load encryption: ${esc(e?.message ?? e)}`, 'err'),
    );
    await Promise.all([refreshBalance(), refreshEmployer(), refreshEmployee(), refreshVerifier()]);
  } catch (e: any) {
    log(esc(e?.message ?? e), 'err');
  }
});

for (const tab of document.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach((t) => t.classList.toggle('on', t === tab));
    document.querySelectorAll('section.view').forEach((v) => v.classList.toggle('on', v.id === tab.dataset.tab));
  });
}

// ---------------------------------------------------------------- test money

async function refreshBalance() {
  const h = await s.read<Hex>(ADDR.token, TOKEN_ABI, 'confidentialBalanceOf', [s.account]);
  $('#bal').textContent = h === ZERO_HANDLE ? '0.00' : '•••• (encrypted)';
  $('#bal').dataset.handle = h;
  const op = await s.read<boolean>(ADDR.token, TOKEN_ABI, 'isOperator', [s.account, ADDR.paystub]);
  $('#opstate').textContent = op ? 'Paystub can pay from this wallet' : 'Paystub cannot pay from this wallet yet';
}

action($('#faucet'), async () => {
  const amount = toUnits($<HTMLInputElement>('#faucetAmt').value);
  log('Minting test USDC…');
  await s.send(ADDR.underlying, ERC20_ABI, 'mint', [s.account, amount]);
  const allowance = await s.read<bigint>(ADDR.underlying, ERC20_ABI, 'allowance', [s.account, ADDR.token]);
  if (allowance < amount) await s.send(ADDR.underlying, ERC20_ABI, 'approve', [ADDR.token, amount]);
  const h = await s.send(ADDR.token, TOKEN_ABI, 'wrap', [s.account, amount]);
  log(`Wrapped ${fromUnits(amount)} into confidential cUSDC ${txLink(h)}`, 'ok');
  await refreshBalance();
});

action($('#reveal'), async () => {
  const h = $('#bal').dataset.handle as Hex;
  const [v] = await s.decrypt(ADDR.token, [h]);
  $('#bal').textContent = fromUnits(v as bigint);
});

action($('#operator'), async () => {
  const until = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
  const h = await s.send(ADDR.token, TOKEN_ABI, 'setOperator', [ADDR.paystub, until]);
  log(`Paystub may now send payroll from your cUSDC for 90 days ${txLink(h)}`, 'ok');
  await refreshBalance();
});

// ---------------------------------------------------------------- employer

type CompanyRow = [Address, string, bigint, bigint, bigint, bigint];

async function refreshEmployer() {
  const ids = await s.read<bigint[]>(ADDR.paystub, PAYSTUB_ABI, 'companiesOfEmployer', [s.account]);
  const sel = $<HTMLSelectElement>('#co');
  const prev = sel.value;
  sel.innerHTML = '';
  for (const id of ids) {
    const c = await s.read<CompanyRow>(ADDR.paystub, PAYSTUB_ABI, 'company', [id]);
    sel.add(new Option(`#${id} ${c[1]}`, id.toString()));
  }
  if (!ids.length) sel.add(new Option('No company yet', ''));
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  await renderCompany();
}

async function renderCompany() {
  const box = $('#staff');
  const v = $<HTMLSelectElement>('#co').value;
  if (!v) return void (box.innerHTML = '<p class="muted">Create a company to start.</p>');
  const id = BigInt(v);
  const c = await s.read<CompanyRow>(ADDR.paystub, PAYSTUB_ABI, 'company', [id]);
  const staff = await s.read<Address[]>(ADDR.paystub, PAYSTUB_ABI, 'staffOf', [id]);
  const rows = staff
    .map(
      (a) =>
        `<tr><td class="mono">${short(a)}</td><td class="salary" data-emp="${a}">••••</td>` +
        `<td><button class="link" data-fire="${a}">Remove</button></td></tr>`,
    )
    .join('');
  box.innerHTML = `
    <p class="muted">${c[3]} payroll runs · last ${when(c[4])} · ${staff.length} of 12 staff</p>
    <table><thead><tr><th>Employee</th><th>Monthly salary</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="3" class="muted">No one hired yet</td></tr>'}</tbody></table>`;
  box.querySelectorAll<HTMLButtonElement>('[data-fire]').forEach((b) =>
    action(b, async () => {
      const h = await s.send(ADDR.paystub, PAYSTUB_ABI, 'removeEmployee', [id, b.dataset.fire]);
      log(`Removed ${short(b.dataset.fire!)} ${txLink(h)}`, 'ok');
      await renderCompany();
    }),
  );
}

$('#co').addEventListener('change', () => void renderCompany().catch((e) => log(esc(e.message), 'err')));

action($('#create'), async () => {
  const name = $<HTMLInputElement>('#coName').value.trim();
  if (!name) throw new Error('Give the company a name');
  const h = await s.send(ADDR.paystub, PAYSTUB_ABI, 'createCompany', [name]);
  log(`Created ${esc(name)} ${txLink(h)}`, 'ok');
  await refreshEmployer();
  const sel = $<HTMLSelectElement>('#co');
  sel.selectedIndex = sel.options.length - 1;
  await renderCompany();
});

action($('#hire'), async () => {
  const id = idInput('#co');
  const who = addressInput('#empAddr');
  const pay = toUnits($<HTMLInputElement>('#empPay').value);
  log('Encrypting salary in your browser…');
  const enc = await s.encrypt64(ADDR.paystub, pay);
  const already = await s.read<boolean>(ADDR.paystub, PAYSTUB_ABI, 'isEmployed', [id, who]);
  const fn = already ? 'updateSalary' : 'addEmployee';
  const h = await s.send(ADDR.paystub, PAYSTUB_ABI, fn, [id, who, enc.handle, enc.proof]);
  log(
    `${already ? 'Updated salary for' : 'Hired'} ${short(who)}. Only you and they can read the amount. ${txLink(h)}`,
    'ok',
  );
  await renderCompany();
});

action($('#showPay'), async () => {
  const id = idInput('#co');
  const cells = [...document.querySelectorAll<HTMLElement>('#staff .salary')];
  const handles = await Promise.all(
    cells.map((c) => s.read<Hex>(ADDR.paystub, PAYSTUB_ABI, 'salaryOf', [id, c.dataset.emp])),
  );
  const vals = await s.decrypt(ADDR.paystub, handles);
  cells.forEach((c, i) => (c.textContent = fromUnits(vals[i] as bigint)));
});

action($('#run'), async () => {
  const id = idInput('#co');
  const op = await s.read<boolean>(ADDR.token, TOKEN_ABI, 'isOperator', [s.account, ADDR.paystub]);
  if (!op) throw new Error('Allow Paystub to pay from your cUSDC first (button in the wallet box).');
  const h = await s.send(ADDR.paystub, PAYSTUB_ABI, 'runPayroll', [id]);
  log(`Payroll sent. Amounts stay encrypted on chain. ${txLink(h)}`, 'ok');
  await Promise.all([renderCompany(), refreshBalance()]);
});

action($('#showTotal'), async () => {
  const id = idInput('#co');
  const h = await s.read<Hex>(ADDR.paystub, PAYSTUB_ABI, 'lastRunTotal', [id]);
  const [v] = await s.decrypt(ADDR.paystub, [h]);
  $('#total').textContent = fromUnits(v as bigint);
});

// ---------------------------------------------------------------- employee

async function refreshEmployee() {
  const ids = await s.read<bigint[]>(ADDR.paystub, PAYSTUB_ABI, 'companiesOfEmployee', [s.account]);
  const box = $('#jobs');
  const sel = $<HTMLSelectElement>('#proofCo');
  sel.innerHTML = '';
  if (!ids.length) {
    box.innerHTML = '<p class="muted">No employer has added this wallet yet.</p>';
    sel.add(new Option('No employer yet', ''));
    return;
  }
  let html = '';
  for (const id of ids) {
    const c = await s.read<CompanyRow>(ADDR.paystub, PAYSTUB_ABI, 'company', [id]);
    const n = await s.read<bigint>(ADDR.paystub, PAYSTUB_ABI, 'payslipCount', [id, s.account]);
    const on = await s.read<boolean>(ADDR.paystub, PAYSTUB_ABI, 'isEmployed', [id, s.account]);
    sel.add(new Option(`#${id} ${c[1]}`, id.toString()));
    let slips = '';
    for (let i = n - 1n; i >= 0n && i >= n - 6n; i--) {
      const [run, paidAt, amount] = await s.read<[bigint, bigint, Hex]>(ADDR.paystub, PAYSTUB_ABI, 'payslip', [
        id,
        s.account,
        i,
      ]);
      slips += `<tr><td>Run ${run}</td><td>${when(paidAt)}</td><td class="slip" data-h="${amount}">••••</td></tr>`;
    }
    html += `<div class="card"><h4>${esc(c[1])} <span class="muted">#${id} · ${on ? 'employed' : 'former'} · employer ${short(c[0])}</span></h4>
      <p>Salary: <b class="mysal" data-co="${id}">••••</b></p>
      <table><thead><tr><th>Payslip</th><th>Paid</th><th>Amount</th></tr></thead>
      <tbody>${slips || '<tr><td colspan="3" class="muted">No paychecks yet</td></tr>'}</tbody></table></div>`;
  }
  box.innerHTML = html;
}

action($('#showMine'), async () => {
  const sal = [...document.querySelectorAll<HTMLElement>('.mysal')];
  const salH = await Promise.all(
    sal.map((e) => s.read<Hex>(ADDR.paystub, PAYSTUB_ABI, 'salaryOf', [BigInt(e.dataset.co!), s.account])),
  );
  const slips = [...document.querySelectorAll<HTMLElement>('.slip')];
  const vals = await s.decrypt(ADDR.paystub, [...salH, ...slips.map((e) => e.dataset.h as Hex)]);
  sal.forEach((e, i) => (e.textContent = fromUnits(vals[i] as bigint)));
  slips.forEach((e, i) => (e.textContent = fromUnits(vals[sal.length + i] as bigint)));
});

action($('#prove'), async () => {
  const id = idInput('#proofCo');
  const verifier = addressInput('#verAddr');
  const bar = toUnits($<HTMLInputElement>('#bar').value);
  const runs = Number($<HTMLSelectElement>('#runs').value);
  log('Encrypting the income bar in your browser…');
  const enc = await s.encrypt64(ADDR.paystub, bar);
  const h = await s.send(ADDR.paystub, PAYSTUB_ABI, 'proveIncome', [id, verifier, enc.handle, enc.proof, runs]);
  log(`Proof sent to ${short(verifier)}. They see yes or no, and the bar you set. Nothing else. ${txLink(h)}`, 'ok');
});

// ---------------------------------------------------------------- verifier

type ProofRow = {
  companyId: bigint;
  employee: Address;
  verifier: Address;
  runsChecked: number;
  employedAtProof: boolean;
  createdAt: bigint;
  threshold: Hex;
  result: Hex;
};

async function refreshVerifier() {
  const ids = await s.read<bigint[]>(ADDR.paystub, PAYSTUB_ABI, 'proofsForVerifier', [s.account]);
  const box = $('#proofs');
  if (!ids.length) return void (box.innerHTML = '<p class="muted">No one has sent this wallet a proof yet.</p>');
  let rows = '';
  for (const id of [...ids].reverse()) {
    const p = await s.read<ProofRow>(ADDR.paystub, PAYSTUB_ABI, 'proof', [id]);
    const c = await s.read<CompanyRow>(ADDR.paystub, PAYSTUB_ABI, 'company', [p.companyId]);
    rows += `<tr><td>#${id}</td><td class="mono">${short(p.employee)}</td><td>${esc(c[1])}</td>
      <td>last ${p.runsChecked} paychecks${p.employedAtProof ? '' : ' (left job)'}</td><td>${when(p.createdAt)}</td>
      <td class="bar" data-h="${p.threshold}">••••</td><td class="res" data-h="${p.result}">••••</td></tr>`;
  }
  box.innerHTML = `<table><thead><tr><th>Proof</th><th>From</th><th>Employer</th><th>Checked</th><th>Sent</th>
    <th>Bar</th><th>Every paycheck ≥ bar?</th></tr></thead><tbody>${rows}</tbody></table>`;
}

action($('#check'), async () => {
  const bars = [...document.querySelectorAll<HTMLElement>('#proofs .bar')];
  const res = [...document.querySelectorAll<HTMLElement>('#proofs .res')];
  const vals = await s.decrypt(ADDR.paystub, [
    ...bars.map((e) => e.dataset.h as Hex),
    ...res.map((e) => e.dataset.h as Hex),
  ]);
  bars.forEach((e, i) => (e.textContent = fromUnits(vals[i] as bigint)));
  res.forEach((e, i) => {
    const ok = vals[bars.length + i] === true;
    e.textContent = ok ? 'Yes' : 'No';
    e.className = `res ${ok ? 'yes' : 'no'}`;
  });
});

for (const [btn, fn] of [
  ['#refreshEmp', refreshEmployer],
  ['#refreshMe', refreshEmployee],
  ['#refreshVer', refreshVerifier],
  ['#refreshBal', refreshBalance],
] as const) {
  action($(btn), fn);
}

async function showGas() {
  $('#fullAddr').textContent = s.account;
  const wei = await s.publicClient.getBalance({ address: s.account });
  $('#tbnb').textContent = `${Number(formatEther(wei)).toFixed(4)} tBNB`;
}

action($('#deploy'), async () => {
  await showGas();
  const hash = await s.wallet.deployContract({
    abi: PAYSTUB_ABI as any,
    bytecode: PAYSTUB_BYTECODE,
    args: [ADDR.token],
    account: s.account,
    chain: bscTestnet,
  });
  log(`Deploying Paystub: ${txLink(hash)}`);
  const receipt = await s.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`Deploy failed: ${hash}`);
  const addr = receipt.contractAddress;
  localStorage.setItem('paystub', addr);
  $('#deployed').innerHTML =
    `Deployed at <b>${esc(addr)}</b> <button id="copyDeployed" class="link">copy</button> ` +
    `<button id="useDeployed" class="link">open the app with it</button>`;
  $('#copyDeployed').addEventListener('click', () => navigator.clipboard.writeText(addr));
  $('#useDeployed').addEventListener('click', () => location.reload());
  log(`Paystub deployed at ${esc(addr)}. Copy the address and send it to the team.`, 'ok');
});

$('#copyAddr').addEventListener('click', () => s.account && navigator.clipboard.writeText(s.account));

if (!ADDR.paystub) {
  $('#deployBox').hidden = false;
  log('This build has no contract address yet. Connect your wallet and press Deploy Paystub.', 'err');
}
$('#contract').innerHTML = ADDR.paystub
  ? `<a href="${bscTestnet.blockExplorers.default.url}/address/${ADDR.paystub}" target="_blank" rel="noopener">${short(ADDR.paystub)}</a>`
  : 'not deployed';
