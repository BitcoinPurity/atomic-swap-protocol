//! Chain observations from the configured Electrum service.
//!
//! Outpoint monitoring uses indexed Electrum observations.
//! ```compile_fail
//! use purity_chain_backends::RegtestOutpointScan;
//! ```
//! ```compile_fail
//! use purity_chain_backends::RegtestHeaderPath;
//! let _ = RegtestHeaderPath::verify;
//! ```
//! ```compile_fail
//! use purity_chain_backends::RegtestHeaderPath;
//! let _ = RegtestHeaderPath::verify_full_block;
//! ```

use thiserror::Error;

#[cfg(feature = "native")]
mod native;
#[cfg(feature = "native")]
pub use native::*;
#[cfg(feature = "native")]
mod electrum;
#[cfg(feature = "native")]
pub use electrum::{
    ElectrumBackend, ElectrumIndexedTransaction, ElectrumOutpointObservation,
    ElectrumScriptHistory, ElectrumScriptMempool,
};
mod observations;
pub use observations::{
    LookupFailure, ObservationSource, SpendingObservation, TipObservation, TransactionLocation,
    TransactionObservation, UtxoAvailability, UtxoObservation,
};
mod proof;
#[cfg(feature = "test-fixtures")]
pub use proof::test_fixtures;
pub use proof::{
    check_regtest_funding_inputs, CheckedFundingInputs, FundingAncestorLocator,
    FundingInputLocator, FundingInputPolicy, RegtestHeaderPath, RegtestIsolatedInput,
    TipTransition, VerifiedInclusion, VerifiedOutpointScan, VerifiedRegtestHtlcOutput,
};
mod profile;
pub use profile::{ChainKind, RegtestRuntimeProfile};
mod signet_path;
pub use signet_path::{
    InclusionProof, IsolationInclusion, PublicNetwork, SignetHeaderPath,
    SignetIndexedIsolationRequest, SignetInputIsolation, MAX_SIGNET_ANCESTRY_SPENDS,
};
#[derive(Debug, Error)]
pub enum Error {
    #[error("invalid or insecure backend configuration")]
    Config,
    #[error("node transport unavailable")]
    Transport,
    #[error("chain identity mismatch or non-regtest network")]
    Chain,
    #[error("invalid node response")]
    Response,
    #[error("script history exceeds the local budget")]
    HistoryTooLarge,
}
