#![no_main]
libfuzzer_sys::fuzz_target!(|data:&[u8]|{
 if let Ok(value)=purity_wire::parse_strict(data){let bytes=purity_wire::canonical(&value).unwrap();assert_eq!(purity_wire::parse_strict(&bytes).unwrap(),value);}
 let _=purity_wire::verify(data,purity_wire::VerifyTime{now:1800000001,future_tolerance:120});
});
