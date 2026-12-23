# Experimental confirmed-path wallet balance v1

REQ-006 / REQ-009 / TASK-010. Application read composition, not a new wire protocol,
funding authorization, global UTXO assertion or price oracle. Mainnet remains disabled.

readWalletBalance MUST use the unlocked owner's authenticated getProfiles/getPublic
and genuine locally configured BrowserChainBackend implementations. Model backends
are testing inputs, not independent cryptographic verifiers. Production composition
MUST obtain both verified snapshots, match bitcoin/purity profile ids and chain kinds,
and discover the exact native-derived wallet script across start_height..tip. Root
profiles are user trust inputs; neither service hints nor address HRP selects a chain.

Options are exactly start_height, policy={min_root_height,min_root_depth}, and
locators={bitcoin:[IsolatedInputLocator],purity:[IsolatedInputLocator]}. Heights/amounts
are canonical u64 decimal strings; vout and locator semantics follow the existing
isolation verifier. Start height is positive, root depth positive. Duplicate/unrelated
locators MUST fail. At most 256 locators and 1000 discovered outputs per asset are
accepted; exceeding a bound MUST reject, never silently truncate a reported balance.

Each output MUST bind exact wallet script, profile, tip, txid/vout and amount. Spent
outputs are retained as history but excluded from totals. Coinbase with fewer than
100 confirmations is immature for next-block spending and MUST NOT become a candidate.
Mature coinbase MAY derive a direct root locator. Ordinary transfers MAY supply a
public positive ancestor path; absent path MUST be unresolved, not discarded from
confirmed-path observations or falsely called safe. Supplied paths MUST be verified
against both owned snapshots by the existing complete isolation/consumption reader;
amount/script/outpoint/tips must match the discovered output. Failure MUST reject.

Per-asset sums are exact integer strings: observed_no_confirmed_spend,
immature_coinbase, isolated_mature_candidates, unresolved_source. Every aggregate
MUST fit u64. Source verified candidates remain relative evidence, not spend permission.
Mempool/global UTXO, fee/risk/ownership signing consent and current funds dispatcher
checks remain separate mandatory gates. No private material or raw transaction
broadcast belongs to this API.

Before return both tips and owner identity/profile scope MUST be rechecked. Clock
rollback, abort, closed/changed owner, changed tip, mismatched source or expiry MUST
reject. One operation has at most 30 seconds of UTC/monotonic time, bounded additionally
by each snapshot/evidence's original expiry. Results MUST be recursively immutable,
format purity-local-wallet-balance-v1, coverage configured_confirmed_path_only and
false funds_authorized/signing_authorized/broadcast_authorized. Partial history from a
chosen start MUST NOT be described as complete wallet history or global balance.

The reference UI takes independent local profile JSON, positive source paths and a
scan start. Only public header/block/transaction queries reach chain-access; key/cookie/
wallet RPC credentials and signer inputs MUST NOT be sent. Saving public settings,
locking/changing wallet or expiry MUST clear prior displayed results and cancel active
read scopes. The UI MUST distinguish confirmed-path amount, immature coinbase,
unresolved transfer sources and isolated mature candidates; it MUST retain the warning
that funding requires fresh dedicated SDK risk/fee/unspent/signing gates.

Current source policy 0/2 is an explicit isolated-regtest inspection setting, not a
mainnet confirmation policy. Automatic full ancestor indexing, all future wallet
addresses, signing/coin selection and trading effects remain separate implementation
work. Supplying a transfer path is supported; refusal when its proof is unavailable
MUST NOT be bypassed by a central service or another chain's RPC null.
