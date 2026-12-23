#![no_main]

use libfuzzer_sys::fuzz_target;
use purity_swap::{Gate, Role, TradeState};

fuzz_target!(|data: &[u8]| {
    let Some((&kind, commands)) = data.split_first() else {
        return;
    };
    let role = if kind & 1 == 0 {
        Role::Initiator
    } else {
        Role::Participant
    };
    let mut state = TradeState::new(role);

    for command in commands.chunks_exact(6).take(256) {
        let exposed = state.secret_exposure_possible;
        let recovering = state.recovery_only;
        let conditions = command[1];
        let now = u64::from(command[2]);
        let deadline = u64::from(command[3]);
        match command[0] % 8 {
            0 => {
                let installed = conditions & 1 != 0;
                let ready = state.ready(installed);
                assert_eq!(ready.is_ok(), installed && !recovering);
                if ready.is_ok() {
                    assert!(state.watch_installed && state.ready_sent);
                }
            }
            1 => state.peer_ready = true,
            2 => {
                if state.can_fund(now, deadline).is_ok() {
                    assert!(!recovering && now < deadline);
                    assert!(state.watch_installed && state.ready_sent && state.peer_ready);
                    state.funding_released = true;
                }
            }
            3 => {
                let gate = Gate {
                    first_confirmed: conditions & 1 != 0,
                    second_confirmed: conditions & 2 != 0,
                    first_unspent: conditions & 4 != 0,
                    second_unspent: conditions & 8 != 0,
                    remaining_budget_ok: conditions & 16 != 0,
                    now,
                    latest_reveal: deadline,
                    observed_at: u64::from(command[4]),
                    max_age: u64::from(command[5]),
                };
                let allowed = role == Role::Initiator
                    && !recovering
                    && state.funding_released
                    && conditions & 31 == 31
                    && (gate.observed_at..deadline).contains(&now)
                    && now.saturating_sub(gate.observed_at) <= gate.max_age;
                assert_eq!(state.mark_exposure(&gate).is_ok(), allowed);
                assert_eq!(state.secret_exposure_possible, exposed || allowed);
            }
            4 => {
                state.reorg();
                assert!(state.recovery_only && !state.settled);
            }
            5 => {
                state.abort();
                assert!(state.recovery_only);
            }
            6 => {
                if state.release_on_abort().is_ok() {
                    assert!(!state.funding_released && !exposed && !state.ready_sent);
                }
            }
            _ => {
                if state.funding_released && !recovering && (exposed || role == Role::Participant) {
                    state.settled = true;
                }
            }
        }
        assert!(!exposed || state.secret_exposure_possible);
        assert!(!recovering || state.recovery_only);
    }
});
