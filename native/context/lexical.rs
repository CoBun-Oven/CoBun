//! Preserve BM25's ASCII camel-case and CJK term boundaries across input blocks.
use super::{UNITS, input};
use core::arch::wasm32::unreachable;

// Every input unit can emit at most one separator and one lowercase character.
static mut OUTPUT: [u16; UNITS * 2] = [0; UNITS * 2];

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *mut u16 {
    (&raw mut OUTPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn normalize(len: usize, previous: u16) -> usize {
    if len > UNITS {
        unreachable()
    }
    // SAFETY: the buffers are distinct, bounded and private to one synchronous isolate.
    let text = unsafe { core::slice::from_raw_parts(input(), len) };
    let destination = unsafe { core::slice::from_raw_parts_mut(output(), UNITS * 2) };
    let mut used = 0;
    let mut lower = (97..=122).contains(&previous);
    let mut separator = false;
    for &c in text {
        let upper = (65..=90).contains(&c);
        let word = upper || matches!(c, 97..=122 | 48..=57 | 0x4e00..=0x9fa5);
        if (lower && upper) || (!word && !separator) {
            destination[used] = 32;
            used += 1;
        }
        if word {
            destination[used] = if upper { c + 32 } else { c };
            used += 1;
        }
        lower = (97..=122).contains(&c);
        separator = !word;
    }
    used
}
