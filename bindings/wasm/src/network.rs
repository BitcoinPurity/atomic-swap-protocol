use crate::{
    chain::{bytes, public_signet_chain},
    swap::integer,
};
use bitcoin::block::Header;
use purity_chain_backends::{ChainKind, Error, PublicNetwork, SignetHeaderPath};
use std::cell::{OnceCell, RefCell};
use wasm_bindgen::prelude::*;

pub(super) const MAX_HEADER_PAGE: usize = 2016;

thread_local! {
    static SELECTED: OnceCell<PublicNetwork> = const { OnceCell::new() };
    // The mainnet chains that this instance authenticated, for Bitcoin and Purity.
    static HEADERS: RefCell<[Option<SignetHeaderPath>; 2]> = const { RefCell::new([None, None]) };
}

/// The public network of this instance. The first use fixes it, with Signet as default.
pub(super) fn selected() -> PublicNetwork {
    SELECTED.with(|network| *network.get_or_init(|| PublicNetwork::Signet))
}

pub(super) fn name() -> &'static str {
    selected().as_str()
}

/// Selects the network before any other public-network call. A later change is refused.
#[wasm_bindgen]
pub fn select_public_network(network: &str) -> Result<(), JsValue> {
    let requested = match network {
        "signet" => PublicNetwork::Signet,
        "mainnet" => PublicNetwork::Mainnet,
        _ => return Err(JsValue::from_str("unsupported public network")),
    };
    if SELECTED.with(|current| *current.get_or_init(|| requested)) != requested {
        return Err(JsValue::from_str("public network already selected"));
    }
    Ok(())
}

#[wasm_bindgen]
pub fn selected_public_network() -> String {
    name().into()
}

pub(super) fn with_mainnet_headers<T>(
    chain: ChainKind,
    action: impl FnOnce(&mut SignetHeaderPath) -> Result<T, Error>,
) -> Result<T, ()> {
    if selected() != PublicNetwork::Mainnet {
        return Err(());
    }
    HEADERS.with_borrow_mut(|chains| {
        let known = &mut chains[usize::from(chain == ChainKind::Purity)];
        if known.is_none() {
            *known = Some(SignetHeaderPath::mainnet_checkpoint(chain).map_err(|_| ())?);
        }
        action(known.as_mut().ok_or(())?).map_err(|_| ())
    })
}

/// The height through which this instance knows the chain.
#[wasm_bindgen]
pub fn mainnet_header_height(chain: &str) -> Result<String, JsValue> {
    with_mainnet_headers(public_signet_chain(chain)?, |known| Ok(known.tip_height()))
        .map(|height| height.to_string())
        .map_err(|_| JsValue::from_str("mainnet headers are unavailable"))
}

/// Authenticates one page of consecutive headers. False means that the known chain has more work.
#[wasm_bindgen]
pub fn add_mainnet_headers(
    chain: &str,
    start_height: &str,
    headers_hex: &str,
    observed_at_utc: &str,
) -> Result<bool, JsValue> {
    let raw = bytes(headers_hex, MAX_HEADER_PAGE * Header::SIZE)?;
    let start = integer(start_height)?;
    let observed = integer(observed_at_utc)?;
    with_mainnet_headers(public_signet_chain(chain)?, |known| {
        known.adopt(start, &raw, observed)
    })
    .map_err(|_| JsValue::from_str("invalid mainnet headers"))
}

/// The last `count` known headers through `height`.
#[wasm_bindgen]
pub fn mainnet_header_window(chain: &str, height: &str, count: u32) -> Result<String, JsValue> {
    let height = integer(height)?;
    with_mainnet_headers(public_signet_chain(chain)?, |known| {
        known.headers_through(height, count as usize)
    })
    .map(hex::encode)
    .map_err(|_| JsValue::from_str("mainnet headers are unavailable"))
}
