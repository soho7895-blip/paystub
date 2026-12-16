// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title Paystub
/// @notice Confidential payroll in an ERC-7984 token (cUSDC on BNB Chain), plus private proof of income.
///
/// Who can decrypt what:
///  - A salary is visible to its employer and its employee. Nobody else, not even other staff.
///  - A paycheck (the amount actually transferred) is visible to its employer and its employee.
///  - The total of a payroll run is visible to the employer only.
///  - An income proof is an encrypted yes/no ("my last N paychecks were each at least X").
///    The employee picks one verifier (a landlord, a lender). Only that verifier and the
///    employee can decrypt the answer and the encrypted bar X. The amounts are never revealed.
///
/// What stays public: company names, who employs whom, how many payroll runs happened and when,
/// and which verifier received an income proof from which employee.
contract Paystub is ZamaMultiChainConfig {
    uint256 public constant MAX_STAFF = 12;
    uint8 public constant MAX_PROOF_RUNS = 6;

    struct Company {
        address employer;
        string name;
        uint64 createdAt;
        uint64 runs;
        uint64 lastRunAt;
        euint64 lastRunTotal;
        address[] staff;
    }

    struct Employee {
        bool active;
        bool everJoined;
        uint32 index;
        euint64 salary;
    }

    struct Payslip {
        uint64 run;
        uint64 paidAt;
        euint64 amount;
    }

    struct Proof {
        uint256 companyId;
        address employee;
        address verifier;
        uint8 runsChecked;
        bool employedAtProof;
        uint64 createdAt;
        euint64 threshold;
        ebool result;
    }

    IERC7984 public immutable token;

    uint256 public companyCount;
    mapping(uint256 => Company) private _companies;
    mapping(uint256 => mapping(address => Employee)) private _employees;
    mapping(uint256 => mapping(address => Payslip[])) private _payslips;
    mapping(address => uint256[]) private _companiesOfEmployer;
    mapping(address => uint256[]) private _companiesOfEmployee;

    Proof[] private _proofs;
    mapping(address => uint256[]) private _proofsForVerifier;
    mapping(address => uint256[]) private _proofsByEmployee;

    event CompanyCreated(uint256 indexed companyId, address indexed employer, string name);
    event EmployeeAdded(uint256 indexed companyId, address indexed employee);
    event SalaryUpdated(uint256 indexed companyId, address indexed employee);
    event EmployeeRemoved(uint256 indexed companyId, address indexed employee);
    event PayrollRun(uint256 indexed companyId, uint64 indexed run, uint256 staffPaid);
    event IncomeProved(
        uint256 indexed proofId,
        uint256 indexed companyId,
        address indexed verifier,
        address employee,
        uint8 runsChecked
    );

    error NotEmployer();
    error UnknownCompany();
    error AlreadyEmployed();
    error NotEmployed();
    error TooManyStaff();
    error NoStaff();
    error BadAddress();
    error BadRunCount();
    error NotEnoughPaychecks();
    error UnknownProof();

    constructor(IERC7984 token_) {
        if (address(token_) == address(0)) revert BadAddress();
        token = token_;
    }

    modifier onlyEmployer(uint256 companyId) {
        if (companyId >= companyCount) revert UnknownCompany();
        if (_companies[companyId].employer != msg.sender) revert NotEmployer();
        _;
    }

    // ---------------------------------------------------------------- employer

    function createCompany(string calldata name) external returns (uint256 companyId) {
        companyId = companyCount++;
        Company storage c = _companies[companyId];
        c.employer = msg.sender;
        c.name = name;
        c.createdAt = uint64(block.timestamp);
        _companiesOfEmployer[msg.sender].push(companyId);
        emit CompanyCreated(companyId, msg.sender, name);
    }

    function addEmployee(
        uint256 companyId,
        address employee,
        externalEuint64 encryptedSalary,
        bytes calldata inputProof
    ) external onlyEmployer(companyId) {
        if (employee == address(0) || employee == msg.sender) revert BadAddress();
        Company storage c = _companies[companyId];
        Employee storage e = _employees[companyId][employee];
        if (e.active) revert AlreadyEmployed();
        if (c.staff.length >= MAX_STAFF) revert TooManyStaff();

        e.active = true;
        e.index = uint32(c.staff.length);
        c.staff.push(employee);
        if (!e.everJoined) {
            e.everJoined = true;
            _companiesOfEmployee[employee].push(companyId);
        }
        _setSalary(e, employee, FHE.fromExternal(encryptedSalary, inputProof));
        emit EmployeeAdded(companyId, employee);
    }

    function updateSalary(
        uint256 companyId,
        address employee,
        externalEuint64 encryptedSalary,
        bytes calldata inputProof
    ) external onlyEmployer(companyId) {
        Employee storage e = _employees[companyId][employee];
        if (!e.active) revert NotEmployed();
        _setSalary(e, employee, FHE.fromExternal(encryptedSalary, inputProof));
        emit SalaryUpdated(companyId, employee);
    }

    function removeEmployee(uint256 companyId, address employee) external onlyEmployer(companyId) {
        Company storage c = _companies[companyId];
        Employee storage e = _employees[companyId][employee];
        if (!e.active) revert NotEmployed();
        uint256 last = c.staff.length - 1;
        if (e.index != last) {
            address moved = c.staff[last];
            c.staff[e.index] = moved;
            _employees[companyId][moved].index = e.index;
        }
        c.staff.pop();
        e.active = false;
        emit EmployeeRemoved(companyId, employee);
    }

    /// @notice Pays every active employee their encrypted salary from the employer's token balance.
    /// The employer must first make this contract an operator on the token (`token.setOperator`).
    /// If the employer's balance runs short, the token moves 0 for that paycheck; the payslip
    /// records what was really paid, so the employee sees the shortfall and nobody else does.
    function runPayroll(uint256 companyId) external onlyEmployer(companyId) {
        Company storage c = _companies[companyId];
        uint256 n = c.staff.length;
        if (n == 0) revert NoStaff();

        uint64 run = c.runs + 1;
        euint64 total = FHE.asEuint64(0);
        for (uint256 i = 0; i < n; i++) {
            address employee = c.staff[i];
            euint64 salary = _employees[companyId][employee].salary;
            FHE.allowTransient(salary, address(token));
            euint64 paid = token.confidentialTransferFrom(msg.sender, employee, salary);

            FHE.allowThis(paid);
            FHE.allow(paid, employee);
            FHE.allow(paid, msg.sender);
            _payslips[companyId][employee].push(Payslip({run: run, paidAt: uint64(block.timestamp), amount: paid}));
            total = FHE.add(total, paid);
        }
        FHE.allowThis(total);
        FHE.allow(total, msg.sender);
        c.lastRunTotal = total;
        c.runs = run;
        c.lastRunAt = uint64(block.timestamp);
        emit PayrollRun(companyId, run, n);
    }

    // ---------------------------------------------------------------- employee

    /// @notice Proves to `verifier` that each of your last `runs` paychecks from `companyId`
    /// was at least an encrypted amount you choose. The verifier learns only yes or no.
    function proveIncome(
        uint256 companyId,
        address verifier,
        externalEuint64 encryptedThreshold,
        bytes calldata inputProof,
        uint8 runs
    ) external returns (uint256 proofId) {
        if (companyId >= companyCount) revert UnknownCompany();
        if (verifier == address(0) || verifier == msg.sender) revert BadAddress();
        if (runs == 0 || runs > MAX_PROOF_RUNS) revert BadRunCount();
        Payslip[] storage slips = _payslips[companyId][msg.sender];
        uint256 count = slips.length;
        if (count < runs) revert NotEnoughPaychecks();

        euint64 threshold = FHE.fromExternal(encryptedThreshold, inputProof);
        ebool ok = FHE.ge(slips[count - 1].amount, threshold);
        for (uint256 i = 2; i <= runs; i++) {
            ok = FHE.and(ok, FHE.ge(slips[count - i].amount, threshold));
        }

        FHE.allowThis(threshold);
        FHE.allow(threshold, msg.sender);
        FHE.allow(threshold, verifier);
        FHE.allowThis(ok);
        FHE.allow(ok, msg.sender);
        FHE.allow(ok, verifier);

        proofId = _proofs.length;
        _proofs.push(
            Proof({
                companyId: companyId,
                employee: msg.sender,
                verifier: verifier,
                runsChecked: runs,
                employedAtProof: _employees[companyId][msg.sender].active,
                createdAt: uint64(block.timestamp),
                threshold: threshold,
                result: ok
            })
        );
        _proofsForVerifier[verifier].push(proofId);
        _proofsByEmployee[msg.sender].push(proofId);
        emit IncomeProved(proofId, companyId, verifier, msg.sender, runs);
    }

    // ---------------------------------------------------------------- views

    function company(
        uint256 companyId
    )
        external
        view
        returns (address employer, string memory name, uint64 createdAt, uint64 runs, uint64 lastRunAt, uint256 staffCount)
    {
        if (companyId >= companyCount) revert UnknownCompany();
        Company storage c = _companies[companyId];
        return (c.employer, c.name, c.createdAt, c.runs, c.lastRunAt, c.staff.length);
    }

    function staffOf(uint256 companyId) external view returns (address[] memory) {
        return _companies[companyId].staff;
    }

    /// @dev Encrypted handle. Only the employer can decrypt it.
    function lastRunTotal(uint256 companyId) external view returns (euint64) {
        return _companies[companyId].lastRunTotal;
    }

    function isEmployed(uint256 companyId, address employee) external view returns (bool) {
        return _employees[companyId][employee].active;
    }

    /// @dev Encrypted handle. Only the employer and the employee can decrypt it.
    function salaryOf(uint256 companyId, address employee) external view returns (euint64) {
        return _employees[companyId][employee].salary;
    }

    function payslipCount(uint256 companyId, address employee) external view returns (uint256) {
        return _payslips[companyId][employee].length;
    }

    function payslip(
        uint256 companyId,
        address employee,
        uint256 i
    ) external view returns (uint64 run, uint64 paidAt, euint64 amount) {
        Payslip storage p = _payslips[companyId][employee][i];
        return (p.run, p.paidAt, p.amount);
    }

    function proofCount() external view returns (uint256) {
        return _proofs.length;
    }

    function proof(uint256 proofId) external view returns (Proof memory) {
        if (proofId >= _proofs.length) revert UnknownProof();
        return _proofs[proofId];
    }

    function companiesOfEmployer(address employer) external view returns (uint256[] memory) {
        return _companiesOfEmployer[employer];
    }

    function companiesOfEmployee(address employee) external view returns (uint256[] memory) {
        return _companiesOfEmployee[employee];
    }

    function proofsForVerifier(address verifier) external view returns (uint256[] memory) {
        return _proofsForVerifier[verifier];
    }

    function proofsByEmployee(address employee) external view returns (uint256[] memory) {
        return _proofsByEmployee[employee];
    }

    // ---------------------------------------------------------------- internal

    function _setSalary(Employee storage e, address employee, euint64 salary) private {
        e.salary = salary;
        FHE.allowThis(salary);
        FHE.allow(salary, msg.sender);
        FHE.allow(salary, employee);
    }
}
