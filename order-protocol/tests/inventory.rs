use purity_order_protocol::{Inventory, Price, Resolution};
use serde_json::json;
#[test]
fn exact_price_tail_and_wide_integer_arithmetic() {
    let p = Price::new(100_000, 1, 8).unwrap();
    assert_eq!(p.quote(100_000_000).unwrap(), 100_000);
    assert!(p.quote(1).is_err());
    let wide = Price::new(u64::MAX, u64::MAX - 1, 18).unwrap();
    assert!(wide.quote(u64::MAX).is_err());
}
#[test]
fn reservation_is_idempotent_and_prevents_oversell() {
    let mut i = Inventory::new(100, 20, 1).unwrap();
    assert_eq!(i.reserve("take-a", "trade-a", 60).unwrap(), 60);
    assert_eq!(i.reserve("take-a", "trade-a", 60).unwrap(), 60);
    assert!(i.reserve("take-b", "trade-b", 60).is_err());
    assert!(i.reserve("take-a", "other", 60).is_err());
    i.resolve("trade-a", Resolution::Settled).unwrap();
    assert_eq!(i.remaining(), 40);
    i.reserve("take-b", "trade-b", 30).unwrap();
    assert!(i.reserve("tail", "tail", 10).is_err());
    i.resolve("trade-b", Resolution::Settled).unwrap();
    i.reserve("tail", "tail", 10).unwrap();
    assert_eq!(i.available(), 0);
}
#[test]
fn abort_is_not_a_release_and_closed_orders_do_not_reopen() {
    let mut i = Inventory::new(100, 20, 1).unwrap();
    i.reserve("take", "trade", 60).unwrap();
    i.close();
    assert_eq!(i.available(), 40);
    i.resolve("trade", Resolution::RefundConfirmed).unwrap();
    assert_eq!(i.remaining(), 100);
    assert!(i.reserve("new", "new", 30).is_err());
    assert!(i.resolve("trade", Resolution::Settled).is_err());
}

#[test]
fn persisted_inventory_restores_only_consistent_reservations() {
    let mut original = Inventory::new(100, 20, 1).unwrap();
    original.reserve("take-a", "trade-a", 60).unwrap();
    original.reserve("take-b", "trade-b", 20).unwrap();
    original.resolve("trade-b", Resolution::Settled).unwrap();
    let snapshot = serde_json::to_value(&original).unwrap();
    let restored = Inventory::restore(&snapshot, 100, 20, 1).unwrap();
    assert_eq!(restored.remaining(), 80);
    assert_eq!(restored.available(), 20);

    let mut corrupted = snapshot.clone();
    corrupted["reserved"] = json!(0);
    assert!(Inventory::restore(&corrupted, 100, 20, 1).is_err());
    corrupted = snapshot.clone();
    corrupted["trades"]["trade-b"]["take"] = json!("take-a");
    assert!(Inventory::restore(&corrupted, 100, 20, 1).is_err());
    corrupted = snapshot.clone();
    corrupted["unreviewed_state"] = json!(true);
    assert!(Inventory::restore(&corrupted, 100, 20, 1).is_err());
    assert!(Inventory::restore(&snapshot, 101, 20, 1).is_err());
}
