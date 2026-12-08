// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, SafeTransferLib} from "./interfaces/IERC20.sol";

/// @title ElysiumFastBridge
/// @notice Non-custodial intent-based USDC escrow on Elysium L2 (99801 / 99901) enabling instant
///         funding of a trader's deterministic HyperCore Papertrade CREATE2 deposit proxy without
///         waiting out Elysium's 1-5.5 day canonical optimistic withdrawal challenge period.
/// @dev Security invariants:
///      1. Users NEVER lose custody permanently: once `deadline` passes, anyone can trigger
///         `refundExpired(orderId)` to return 100% of escrowed USDC to `order.user`.
///      2. Users CANNOT cancel before `deadline` — preventing race/griefing attacks where a user
///         cancels on Elysium after a solver has already transferred USDC on HyperCore.
///      3. `paused` ONLY gates new `requestBridgeToPapertrade` intents; `confirmFill` and
///         `refundExpired` remain live at all times so funds can never be trapped.
///      4. Each `hyperCoreTxHash` can settle at most one order (replay protection).
contract ElysiumFastBridge {
    using SafeTransferLib for IERC20;

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------

    uint256 public constant BPS_DENOMINATOR = 10_000;
    /// @notice Hard ceiling on solver + protocol fee (1.00%)
    uint16 public constant MAX_FEE_BPS = 100;
    /// @notice Papertrade's minimum HyperCore sweep threshold is 10 USDC (6 decimals)
    uint256 public constant MIN_NET_DEPOSIT = 10e6;
    uint64 public constant MIN_DEADLINE_WINDOW = 60; // 1 minute
    uint64 public constant MAX_DEADLINE_WINDOW = 2 hours;
    uint64 public constant BOND_WITHDRAW_DELAY = 24 hours;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum OrderStatus {
        NONE,
        PENDING,
        FILLED,
        REFUNDED
    }

    struct BridgeOrder {
        address user;
        address hyperCoreDepositProxy;
        uint128 grossAmount;
        uint64 createdAt;
        uint64 deadline;
        uint16 maxFeeBps;
        OrderStatus status;
        address filledBy;
        bytes32 hyperCoreTxHash;
    }

    struct BondWithdrawRequest {
        uint128 amount;
        uint64 unlockAt;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    IERC20 public immutable usdc;

    address public owner;
    address public pendingOwner;
    address public attestor;
    address public feeRecipient;

    /// @notice Protocol share of the solver fee in bps of total fee (e.g. 2000 = 20% of fee)
    uint16 public protocolFeeShareBps;
    uint256 public minSolverBond;
    bool public paused;

    uint256 public nextOrderId = 1;
    uint256 public totalEscrowed;
    uint256 public totalFilledVolume;
    uint256 public accruedProtocolFees;

    mapping(uint256 => BridgeOrder) public orders;
    mapping(bytes32 => bool) public usedFillTxHashes;
    mapping(address => bool) public approvedSolvers;
    mapping(address => uint256) public solverBonds;
    mapping(address => BondWithdrawRequest) public bondWithdrawRequests;

    uint256 private _locked = 1;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event BridgeRequested(
        uint256 indexed orderId,
        address indexed user,
        address indexed hyperCoreDepositProxy,
        uint256 grossAmount,
        uint16 maxFeeBps,
        uint64 deadline
    );

    event BridgeFilled(
        uint256 indexed orderId,
        address indexed solver,
        address indexed user,
        uint256 solverPayout,
        uint256 protocolFee,
        uint16 actualFeeBps,
        bytes32 hyperCoreTxHash
    );

    event BridgeRefunded(uint256 indexed orderId, address indexed user, uint256 grossAmount);
    event SolverApproved(address indexed solver, bool approved);
    event SolverBondDeposited(address indexed solver, uint256 amount, uint256 newBond);
    event SolverBondWithdrawRequested(address indexed solver, uint256 amount, uint64 unlockAt);
    event SolverBondWithdrawn(address indexed solver, uint256 amount, uint256 remainingBond);
    event SolverSlashed(address indexed solver, address indexed recipient, uint256 amount, string reason);
    event ProtocolFeesClaimed(address indexed recipient, uint256 amount);
    event AttestorUpdated(address indexed oldAttestor, address indexed newAttestor);
    event FeeRecipientUpdated(address indexed oldRecipient, address indexed newRecipient);
    event ProtocolFeeShareUpdated(uint16 newShareBps);
    event MinSolverBondUpdated(uint256 newMinBond);
    event PausedUpdated(bool paused);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed newPendingOwner);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error Unauthorized();
    error ZeroAddress();
    error Paused();
    error Reentrancy();
    error InvalidAmount();
    error BelowMinimumNetDeposit();
    error InvalidFeeBps();
    error InvalidDeadline();
    error OrderNotPending();
    error OrderExpired();
    error OrderNotExpired();
    error SolverNotApproved();
    error InsufficientSolverBond();
    error DuplicateFillTxHash();
    error ZeroFillTxHash();
    error WithdrawNotReady();
    error NoWithdrawRequest();

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyAttestor() {
        if (msg.sender != attestor) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(
        address _usdc,
        address _attestor,
        address _feeRecipient,
        uint16 _protocolFeeShareBps,
        uint256 _minSolverBond
    ) {
        if (_usdc == address(0) || _attestor == address(0) || _feeRecipient == address(0)) {
            revert ZeroAddress();
        }
        if (_protocolFeeShareBps > BPS_DENOMINATOR) revert InvalidFeeBps();

        usdc = IERC20(_usdc);
        owner = msg.sender;
        attestor = _attestor;
        feeRecipient = _feeRecipient;
        protocolFeeShareBps = _protocolFeeShareBps;
        minSolverBond = _minSolverBond;
    }

    // -------------------------------------------------------------------------
    // User Entrypoints
    // -------------------------------------------------------------------------

    /// @notice Locks USDC on Elysium for instant HyperCore Papertrade funding by an approved solver.
    /// @param grossAmount Total USDC (6 decimals) escrowed by the user.
    /// @param hyperCoreDepositProxy User's deterministic Papertrade CREATE2 deposit proxy address.
    /// @param maxFeeBps Maximum fee in bps the user is willing to pay (<= MAX_FEE_BPS).
    /// @param deadline Unix timestamp after which the user may reclaim funds if unfilled.
    function requestBridgeToPapertrade(
        uint128 grossAmount,
        address hyperCoreDepositProxy,
        uint16 maxFeeBps,
        uint64 deadline
    ) external nonReentrant returns (uint256 orderId) {
        if (paused) revert Paused();
        if (hyperCoreDepositProxy == address(0)) revert ZeroAddress();
        if (maxFeeBps > MAX_FEE_BPS) revert InvalidFeeBps();
        if (
            deadline < uint64(block.timestamp) + MIN_DEADLINE_WINDOW
                || deadline > uint64(block.timestamp) + MAX_DEADLINE_WINDOW
        ) {
            revert InvalidDeadline();
        }

        uint256 maxFee = (uint256(grossAmount) * maxFeeBps) / BPS_DENOMINATOR;
        uint256 minNet = uint256(grossAmount) - maxFee;
        if (minNet < MIN_NET_DEPOSIT) revert BelowMinimumNetDeposit();

        orderId = nextOrderId++;
        orders[orderId] = BridgeOrder({
            user: msg.sender,
            hyperCoreDepositProxy: hyperCoreDepositProxy,
            grossAmount: grossAmount,
            createdAt: uint64(block.timestamp),
            deadline: deadline,
            maxFeeBps: maxFeeBps,
            status: OrderStatus.PENDING,
            filledBy: address(0),
            hyperCoreTxHash: bytes32(0)
        });

        totalEscrowed += grossAmount;
        usdc.safeTransferFrom(msg.sender, address(this), grossAmount);

        emit BridgeRequested(
            orderId, msg.sender, hyperCoreDepositProxy, grossAmount, maxFeeBps, deadline
        );
    }

    /// @notice Permissionlessly refunds an expired, unfilled order back to the original user.
    function refundExpired(uint256 orderId) external nonReentrant {
        BridgeOrder storage order = orders[orderId];
        if (order.status != OrderStatus.PENDING) revert OrderNotPending();
        if (block.timestamp <= order.deadline) revert OrderNotExpired();

        uint256 amount = order.grossAmount;
        address recipient = order.user;

        order.status = OrderStatus.REFUNDED;
        totalEscrowed -= amount;

        usdc.safeTransfer(recipient, amount);

        emit BridgeRefunded(orderId, recipient, amount);
    }

    // -------------------------------------------------------------------------
    // Attestor / Solver Settlement
    // -------------------------------------------------------------------------

    /// @notice Confirms that `solver` delivered the required net USDC to `order.hyperCoreDepositProxy`
    ///         on HyperCore and releases the escrowed Elysium USDC to the solver (less protocol fee share).
    function confirmFill(
        uint256 orderId,
        address solver,
        uint16 actualFeeBps,
        bytes32 hyperCoreTxHash
    ) external onlyAttestor nonReentrant {
        BridgeOrder storage order = orders[orderId];
        if (order.status != OrderStatus.PENDING) revert OrderNotPending();
        if (block.timestamp > order.deadline) revert OrderExpired();
        if (!approvedSolvers[solver]) revert SolverNotApproved();
        if (solverBonds[solver] < minSolverBond) revert InsufficientSolverBond();
        if (actualFeeBps > order.maxFeeBps) revert InvalidFeeBps();
        if (hyperCoreTxHash == bytes32(0)) revert ZeroFillTxHash();
        if (usedFillTxHashes[hyperCoreTxHash]) revert DuplicateFillTxHash();

        uint256 gross = order.grossAmount;
        uint256 totalFee = (gross * actualFeeBps) / BPS_DENOMINATOR;
        uint256 protocolFee = (totalFee * protocolFeeShareBps) / BPS_DENOMINATOR;
        uint256 solverPayout = gross - protocolFee;

        // Effects before interactions
        usedFillTxHashes[hyperCoreTxHash] = true;
        order.status = OrderStatus.FILLED;
        order.filledBy = solver;
        order.hyperCoreTxHash = hyperCoreTxHash;

        totalEscrowed -= gross;
        totalFilledVolume += gross;
        accruedProtocolFees += protocolFee;

        usdc.safeTransfer(solver, solverPayout);

        emit BridgeFilled(
            orderId, solver, order.user, solverPayout, protocolFee, actualFeeBps, hyperCoreTxHash
        );
    }

    // -------------------------------------------------------------------------
    // Solver Bond Management
    // -------------------------------------------------------------------------

    function depositSolverBond(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        solverBonds[msg.sender] += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit SolverBondDeposited(msg.sender, amount, solverBonds[msg.sender]);
    }

    function requestBondWithdraw(uint128 amount) external {
        if (amount == 0 || amount > solverBonds[msg.sender]) revert InvalidAmount();
        uint64 unlockAt = uint64(block.timestamp) + BOND_WITHDRAW_DELAY;
        bondWithdrawRequests[msg.sender] = BondWithdrawRequest({amount: amount, unlockAt: unlockAt});
        emit SolverBondWithdrawRequested(msg.sender, amount, unlockAt);
    }

    function withdrawSolverBond() external nonReentrant {
        BondWithdrawRequest memory req = bondWithdrawRequests[msg.sender];
        if (req.amount == 0) revert NoWithdrawRequest();
        if (block.timestamp < req.unlockAt) revert WithdrawNotReady();
        if (req.amount > solverBonds[msg.sender]) revert InvalidAmount();

        delete bondWithdrawRequests[msg.sender];
        solverBonds[msg.sender] -= req.amount;
        usdc.safeTransfer(msg.sender, req.amount);

        emit SolverBondWithdrawn(msg.sender, req.amount, solverBonds[msg.sender]);
    }

    // -------------------------------------------------------------------------
    // Admin / Governance
    // -------------------------------------------------------------------------

    function setSolverApproved(address solver, bool approved) external onlyOwner {
        if (solver == address(0)) revert ZeroAddress();
        approvedSolvers[solver] = approved;
        emit SolverApproved(solver, approved);
    }

    function slashSolver(address solver, address recipient, uint256 amount, string calldata reason)
        external
        onlyOwner
        nonReentrant
    {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0 || amount > solverBonds[solver]) revert InvalidAmount();
        solverBonds[solver] -= amount;
        delete bondWithdrawRequests[solver];
        usdc.safeTransfer(recipient, amount);
        emit SolverSlashed(solver, recipient, amount, reason);
    }

    function claimProtocolFees() external nonReentrant {
        if (msg.sender != owner && msg.sender != feeRecipient) revert Unauthorized();
        uint256 amount = accruedProtocolFees;
        if (amount == 0) revert InvalidAmount();
        accruedProtocolFees = 0;
        usdc.safeTransfer(feeRecipient, amount);
        emit ProtocolFeesClaimed(feeRecipient, amount);
    }

    function setAttestor(address newAttestor) external onlyOwner {
        if (newAttestor == address(0)) revert ZeroAddress();
        emit AttestorUpdated(attestor, newAttestor);
        attestor = newAttestor;
    }

    function setFeeRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        emit FeeRecipientUpdated(feeRecipient, newRecipient);
        feeRecipient = newRecipient;
    }

    function setProtocolFeeShareBps(uint16 newShareBps) external onlyOwner {
        if (newShareBps > BPS_DENOMINATOR) revert InvalidFeeBps();
        protocolFeeShareBps = newShareBps;
        emit ProtocolFeeShareUpdated(newShareBps);
    }

    function setMinSolverBond(uint256 newMinBond) external onlyOwner {
        minSolverBond = newMinBond;
        emit MinSolverBondUpdated(newMinBond);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedUpdated(_paused);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    function getOrder(uint256 orderId) external view returns (BridgeOrder memory) {
        return orders[orderId];
    }

    function quoteMinNetOutput(uint256 grossAmount, uint16 feeBps) external pure returns (uint256) {
        if (feeBps > MAX_FEE_BPS) revert InvalidFeeBps();
        return grossAmount - ((grossAmount * feeBps) / BPS_DENOMINATOR);
    }
}
