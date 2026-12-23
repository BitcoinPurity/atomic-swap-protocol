#![no_main]
libfuzzer_sys::fuzz_target!(|data:&[u8]|{
 let mut i=purity_order_protocol::Inventory::new(100,1,1).unwrap();
 for (n,chunk) in data.chunks(2).take(1000).enumerate(){let id=n.to_string();let amount=u64::from(chunk[0]);let _=i.reserve(&id,&id,amount);if chunk.get(1).is_some_and(|b|b&1==1){let _=i.resolve(&id,purity_order_protocol::Resolution::Settled);}assert!(i.available()<=i.remaining());assert!(i.remaining()<=100);}
});
