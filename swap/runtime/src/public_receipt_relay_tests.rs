use crate::relay_inbox::{publish_public_relay_event_checked, RelayInboxError};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::{
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio_tungstenite::tungstenite::{
    accept_hdr,
    handshake::server::{Request, Response},
    Message,
};

fn receipt(lifetime: u64, future: u64) -> VerifiedEvent {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut body = vectors[12]["event"].clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + future;
    body["created_at"] = now.to_string().into();
    body["expires_at"] = (now + lifetime).to_string().into();
    let mut key = [0; 32];
    key[31] = 1;
    purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap()
}

/// A Nostr relay that sends a NIP-42 challenge, then answers one EVENT with
/// `ok`, whose `"echo"` ID is the received event's.
fn relay(ok: Option<Value>) -> (String, Arc<AtomicBool>, thread::JoinHandle<Option<Value>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    let connected = Arc::new(AtomicBool::new(false));
    let marked = connected.clone();
    let handle = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        #[allow(
            clippy::result_large_err,
            reason = "tungstenite's handshake callback fixes the error type"
        )]
        let mut ws = accept_hdr(stream, |_: &Request, response: Response| {
            // Mark the upgrade before sending its response to the client.
            marked.store(true, Ordering::SeqCst);
            Ok(response)
        })
        .unwrap();
        ws.send(Message::Text(
            json!(["AUTH", "challenge"]).to_string().into(),
        ))
        .unwrap();
        let Ok(Message::Text(text)) = ws.read() else {
            return None;
        };
        let sent: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(sent[0], "EVENT");
        assert_eq!(sent.as_array().unwrap().len(), 2);
        if let Some(mut ok) = ok {
            if ok[1] == "echo" {
                ok[1] = sent[1]["id"].clone();
            }
            ws.send(Message::Text(ok.to_string().into())).unwrap();
        }
        Some(sent[1].clone())
    });
    (url, connected, handle)
}

fn unwrapped(nostr: &Value) -> Value {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    purity_wire::nostr::unwrap(&serde_json::to_vec(nostr).unwrap(), now)
        .unwrap()
        .value()
        .clone()
}

#[test]
fn public_transport_checks_after_connecting_and_sends_the_exact_existing_event() {
    let event = receipt(60, 0);
    let (url, connected, handle) = relay(Some(json!(["OK", "echo", true, ""])));
    let mut checks = 0;
    let accepted = publish_public_relay_event_checked(&url, &event, || {
        assert!(connected.load(Ordering::SeqCst));
        checks += 1;
        true
    })
    .unwrap();
    assert!(accepted);
    assert_eq!(checks, 1);
    let sent = handle.join().unwrap().unwrap();
    assert_eq!(unwrapped(&sent), *event.value());
    assert_eq!(sent["tags"], purity_wire::nostr::tags(event.value()));
}

#[test]
fn denied_post_handshake_guard_cannot_publish() {
    let event = receipt(60, 0);
    let (url, connected, handle) = relay(None);
    let mut checks = 0;
    let result = publish_public_relay_event_checked(&url, &event, || {
        assert!(connected.load(Ordering::SeqCst));
        checks += 1;
        false
    });
    assert!(matches!(result, Err(RelayInboxError::Binding)));
    assert_eq!(checks, 1);
    assert!(handle.join().unwrap().is_none());
}

#[test]
fn public_ok_requires_the_exact_event_id_boolean_and_message() {
    let event = receipt(60, 0);
    for ok in [
        json!(["OK", "ab".repeat(32), true, ""]),
        json!(["OK", "echo", "true", ""]),
        json!(["OK", "echo", true]),
        json!(["EOSE", "echo"]),
        json!({"type":"ACK","request_id":"publish","event_id":"echo","accepted":true}),
    ] {
        let (url, _, handle) = relay(Some(ok));
        assert!(matches!(
            publish_public_relay_event_checked(&url, &event, || true),
            Err(RelayInboxError::Protocol)
        ));
        assert_eq!(unwrapped(&handle.join().unwrap().unwrap()), *event.value());
    }
    for (ok, accepted) in [
        (json!(["OK", "echo", false, "blocked: not today"]), false),
        (
            json!(["OK", "echo", false, "duplicate: already have it"]),
            true,
        ),
    ] {
        let (url, _, handle) = relay(Some(ok));
        assert_eq!(
            publish_public_relay_event_checked(&url, &event, || true).unwrap(),
            accepted
        );
        assert_eq!(unwrapped(&handle.join().unwrap().unwrap()), *event.value());
    }
}

#[test]
fn unknown_delivery_and_retry_preserve_the_same_public_signature() {
    let event = receipt(60, 0);
    let (url, _, first) = relay(None);
    assert!(matches!(
        publish_public_relay_event_checked(&url, &event, || true),
        Err(RelayInboxError::Transport)
    ));
    let first = first.join().unwrap().unwrap();
    let (url, _, second) = relay(Some(json!(["OK", "echo", true, ""])));
    assert!(publish_public_relay_event_checked(&url, &event, || true).unwrap());
    let second = second.join().unwrap().unwrap();
    assert_eq!(unwrapped(&first), unwrapped(&second));
    assert_ne!(first["pubkey"], second["pubkey"]);
}

#[test]
fn expiry_and_monotonic_attempt_budget_are_rechecked_after_a_synchronous_guard() {
    for (lifetime, delay) in [(2, 2200), (60, 3200)] {
        let event = receipt(lifetime, 0);
        let (url, _, handle) = relay(None);
        let result = publish_public_relay_event_checked(&url, &event, || {
            thread::sleep(Duration::from_millis(delay));
            true
        });
        assert!(result.is_err());
        assert!(handle.join().unwrap().is_none());
    }
}

#[test]
fn invalid_url_kind_and_future_public_event_are_rejected_before_any_guard() {
    let event = receipt(60, 0);
    for url in [
        "ws://example.org/ws",
        "wss://user:password@example.org/ws",
        "https://127.0.0.1/ws",
    ] {
        assert!(matches!(
            publish_public_relay_event_checked(url, &event, || panic!("must not check")),
            Err(RelayInboxError::Binding)
        ));
    }
    assert!(matches!(
        publish_public_relay_event_checked("ws://127.0.0.1:9", &receipt(60, 3600), || panic!(
            "must not check"
        )),
        Err(RelayInboxError::Binding)
    ));
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let order = purity_wire::verify(
        &purity_wire::canonical(&vectors[0]["event"]).unwrap(),
        VerifyTime {
            now: purity_wire::uint(&vectors[0]["event"]["created_at"]).unwrap(),
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(matches!(
        publish_public_relay_event_checked("ws://127.0.0.1:9", &order, || panic!("must not check")),
        Err(RelayInboxError::Binding)
    ));
}

#[test]
fn post_connect_guard_can_query_the_synchronous_electrum_backend() {
    use bitcoin::{blockdata::constants::genesis_block, consensus::serialize, Network};
    use purity_chain_backends::ElectrumBackend;
    use std::io::{BufRead, BufReader, Write};

    let anchor = bitcoin::block::Header {
        nonce: 100,
        ..genesis_block(Network::Regtest).header
    };
    let tip = bitcoin::block::Header {
        prev_blockhash: anchor.block_hash(),
        nonce: 101,
        ..anchor
    };
    let profile =
        crate::fixture_electrum::electrum_profile("purity", &anchor.block_hash().to_string());
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let backend = ElectrumBackend::from_runtime_profile(
        &format!("tcp://{}", listener.local_addr().unwrap()),
        &profile,
    )
    .unwrap();
    let electrum = thread::spawn(move || {
        listener.set_nonblocking(true).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(std::time::Instant::now() < deadline);
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("Electrum fixture accept: {error}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut input = BufReader::new(stream.try_clone().unwrap());
        for (method, params, result) in [
            ("server.version", None, json!(["fixture", "1.4"])),
            (
                "blockchain.block.header",
                Some(json!([1])),
                json!(hex::encode(serialize(&anchor))),
            ),
            (
                "blockchain.headers.subscribe",
                Some(json!([])),
                json!({"height":2,"hex":hex::encode(serialize(&tip))}),
            ),
        ] {
            let mut line = String::new();
            assert!(input.read_line(&mut line).unwrap() > 0);
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["method"], method);
            if let Some(params) = params {
                assert_eq!(request["params"], params);
            }
            writeln!(
                stream,
                "{}",
                json!({"id":request["id"],"result":result,"error":null})
            )
            .unwrap();
        }
    });
    let event = receipt(60, 0);
    let (url, _, delivered) = relay(Some(json!(["OK", "echo", true, ""])));
    assert!(publish_public_relay_event_checked(&url, &event, || {
        backend.tip_position().unwrap() == (2, tip)
    })
    .unwrap());
    electrum.join().unwrap();
    assert_eq!(
        unwrapped(&delivered.join().unwrap().unwrap()),
        *event.value()
    );
}
