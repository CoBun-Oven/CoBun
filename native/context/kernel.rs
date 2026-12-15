//! Bounded, allocation-free UTF-16 cost and lexical kernel. No host imports, filesystem or threads.
//! One unit of the result is 1/16 of an estimated token. JSON mode excludes the quotes.
#![no_std]

mod lexical;

use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

const UNITS: usize = 32768;
static mut INPUT: [u16; UNITS] = [0; UNITS];

#[unsafe(no_mangle)]
pub extern "C" fn input() -> *mut u16 {
    (&raw mut INPUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn capacity() -> usize {
    UNITS
}

#[unsafe(no_mangle)]
pub extern "C" fn measure(len: usize, json: u32) -> u32 {
    if len > UNITS {
        unreachable()
    }
    // SAFETY: the only caller writes this non-shared memory before calling measure.
    // No callbacks can reenter, and there are no reads past the supplied length.
    let text = unsafe { core::slice::from_raw_parts(input(), len) };
    if json != 0 {
        cost::<true>(text)
    } else {
        cost::<false>(text)
    }
}

#[inline(always)]
fn cost<const JSON: bool>(text: &[u16]) -> u32 {
    let mut weight = 5 * (text.len() / 8 * 8) as u32;
    let mut carry = 0;
    let mut blocks = text.chunks_exact(8);
    for block in &mut blocks {
        // SAFETY: exactly eight consecutive UTF-16 units, unaligned loads are permitted.
        let c = unsafe { v128_load(block.as_ptr().cast()) };
        let wide = i16x8_bitmask(u16x8_gt(c, u16x8_splat(127)));
        weight += 11 * wide.count_ones();
        if wide != 0 {
            let tag = u16x8_shr(c, 10);
            let high = i16x8_bitmask(i16x8_eq(tag, u16x8_splat(54))) as u16;
            let low = i16x8_bitmask(i16x8_eq(tag, u16x8_splat(55))) as u16;
            let pairs = ((high << 1 | carry) & low).count_ones();
            carry = high >> 7;
            // JSON.stringify emits six ASCII characters for each unpaired surrogate.
            if JSON {
                weight += 14 * ((high | low).count_ones());
            }
            weight -= if JSON { 44 } else { 16 } * pairs;
        } else {
            carry = 0;
        }
        if JSON {
            let control = u16x8_lt(c, u16x8_splat(32));
            let escaped = v128_or(i16x8_eq(c, u16x8_splat(34)), i16x8_eq(c, u16x8_splat(92)));
            weight += 5 * i16x8_bitmask(v128_or(control, escaped)).count_ones();
            // Only backspace, tab, newline, form feed and carriage return have short escapes.
            let long = v128_or(
                v128_or(u16x8_lt(c, u16x8_splat(8)), i16x8_eq(c, u16x8_splat(11))),
                u16x8_gt(c, u16x8_splat(13)),
            );
            weight += 20 * i16x8_bitmask(v128_and(control, long)).count_ones();
        }
    }
    for &unit in blocks.remainder() {
        let extra = match unit {
            0xdc00..=0xdfff if carry != 0 => {
                if JSON {
                    weight -= 14;
                }
                0
            }
            0xd800..=0xdfff if JSON => 30,
            128.. => 16,
            8..=10 | 12 | 13 | 34 | 92 if JSON => 10,
            0..=31 if JSON => 30,
            _ => 5,
        };
        weight += extra;
        carry = u16::from((0xd800..=0xdbff).contains(&unit));
    }
    weight
}
