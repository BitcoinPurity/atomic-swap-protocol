use purity_order_protocol::{Inventory, Price, Resolution};
#[test]
fn fills_and_resolution_never_oversell_in_small_exhaustive_interleavings() {
    for amount in 1..30 {
        for a in 1..=amount {
            for b in 1..=amount {
                for first_settles in [true, false] {
                    let mut i = Inventory::new(amount, 1, 1).unwrap();
                    i.reserve("a", "a", a).unwrap();
                    let accepted = i.reserve("b", "b", b).is_ok();
                    assert_eq!(accepted, a + b <= amount);
                    i.resolve(
                        "a",
                        if first_settles {
                            Resolution::Settled
                        } else {
                            Resolution::RefundConfirmed
                        },
                    )
                    .unwrap();
                    if accepted {
                        i.resolve("b", Resolution::Settled).unwrap();
                    }
                    assert!(i.available() <= i.remaining());
                    assert_eq!(
                        i.remaining(),
                        amount - if first_settles { a } else { 0 } - if accepted { b } else { 0 }
                    );
                }
            }
        }
    }
}
#[test]
fn maximum_integer_math_is_exact_or_rejected_without_wrapping() {
    let p = Price::new(u64::MAX, 1, 18).unwrap();
    assert!(p.quote(u64::MAX).is_err());
    let p = Price::new(1, u64::MAX, 18).unwrap();
    assert!(p.step() > u64::MAX.into());
    assert!(p.quote(u64::MAX).is_err());
}
