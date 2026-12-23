# Experimental static TAKE form v1

The reference regtest page exposes typed local TAKE inputs and the existing protected wallet signer. It MUST NOT send TAKE/PRIVATE, accept an order, reserve inventory, fund or reveal a secret from this form.

## Input and source

`takeDraft(row, values, now_utc)` builds the unchanged TAKE draft. Quantity is decimal BTC1 with at most8fraction digits and exact conversion to minimal units. All durations, amounts and budgets are canonical u64 decimal strings. Unknown input fields, nonboolean replacement flags, unsupported observation mode, overflow, invalid deadline ordering or invalid lock-gap bounds MUST fail before wallet approval.

First/second/reveal waits are relative UTC seconds at draft creation, strictly increasing. Draft expiry is the minimum of now plus requested lifetime, original ORDER expiry and first funding deadline. These are wall-clock negotiation times, not chain MTP. Native preflight still checks fill quantum, remaining/reserved/min_fill, fees/dust, schema and role; this builder MUST NOT replace those checks.

BTC and BTC1 each expose independent confirmation count/chainwork, MTP advance/lag, confirmation/observation/reorg/fee-bump budgets, observation mode/replacement requirement and fee/net/CPFP constraints. Chain IDs are resolved from the authenticated original BTC1/BTC context and sorted into the wire arrays. The current test-v1 schema remains fixed; no new policy wire version is introduced. One-confirmation defaults are exclusively for regtest, never a common mainnet security threshold. MTP margins default7200seconds per chain; funding/reveal actions will need current independent risk evaluation, not these form declarations alone.

Discovery rows provide immutable `controls_json` alongside order_json. It contains the retained verified same-author/order controls used for Native projection. It is a local view, not proof of globally current inventory. The UI MUST capture the currently selectable order/revision and original controls; missing/conflicting/expired or disconnected views cannot be selected for this action.

## UI and lifecycle

The UI requires an unlocked wallet, selected original session with correct fixed role, and a current local discovery choice. Maker-fill origins and already read TAKE markers disable creation. The wallet remains the authority for bound/maker/TAKE uniqueness even if a button is temporarily available. The existing SIGN_TAKE dialog shows the exact frozen proposal; signing and sending are separate actions.

A changed selected order, revision/cancellation/expiry, source disappearance, discovery stop, public profile/settings change, wallet lock or captured form input change MUST abort the in-flight UI approval via its signal. No incomplete UI result may be treated as permission to send. The protected wallet may preserve prepared/signed original history after interruptions; the UI MUST direct the user to read it, not silently re-sign.

Completed output MUST say signed and encrypted but not sent/accepted. A refusal MUST leave no new proposal. Read original TAKE MUST work without live discovery and use historical authenticated wallet state; current order expiry does not erase it. Export MUST use the encrypted TAKE export only, with no plaintext private intent or secret. Root/session/other histories and latestness evidence are still needed for a complete recovery bundle.

The actual sender, maker acceptance/rejection and inventory, funds/recovery/receipt UI and full Phase8/9 gates remain separate required work. This form does not claim a completed swap application or authorize mainnet.
