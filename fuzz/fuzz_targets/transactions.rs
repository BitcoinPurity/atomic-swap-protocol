#![no_main]
libfuzzer_sys::fuzz_target!(|data:&[u8]|{
 if data.len()>100_000{return}
 if let Ok(tx)=bitcoin::consensus::deserialize::<bitcoin::Transaction>(data){assert_eq!(bitcoin::consensus::deserialize::<bitcoin::Transaction>(&bitcoin::consensus::serialize(&tx)).unwrap(),tx);}
});
