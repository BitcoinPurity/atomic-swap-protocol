use serde_json::{json, Value};
use std::{
    error::Error,
    io::{self, Write},
    path::Path,
    time::{Duration, Instant},
};

pub fn wait_for_fixture_signal(request: &Value) -> Result<(), Box<dyn Error>> {
    if let Some(marker) = request["pause_before_dispatch_marker"].as_str() {
        println!("{}", json!({"status":"ready_to_dispatch"}));
        io::stdout().flush()?;
        let deadline = Instant::now() + Duration::from_secs(60);
        while !Path::new(marker).exists() {
            if Instant::now() >= deadline {
                return Err("dispatch fixture signal timeout".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    Ok(())
}
