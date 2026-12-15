//! Match content-defined ranges from the signed catalog against one installation cache.
//! Reused bytes pass the same complete-image verification as network bytes.
use crate::{
    cache::Cache,
    catalog::{MAX_PACKAGE, Package},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

const MIN: usize = 64 * 1024;
const MAX: usize = 512 * 1024;
const RECORD: usize = 36;

fn boundary(data: &[u8]) -> usize {
    let end = data.len().min(MAX);
    let mut hash = 0u32;
    for (i, byte) in data[..end].iter().enumerate().skip(MIN) {
        let gear = (u32::from(*byte) + 1).pow(2).wrapping_mul(0x9e3779b1);
        hash = (hash << 1).wrapping_add(gear);
        if hash & 0x1ffff == 0 {
            return i + 1;
        }
    }
    end
}

pub(super) struct Reuse {
    bytes: Vec<u8>,
    ranges: BTreeMap<u64, Range<usize>>,
}

impl Reuse {
    pub(super) fn plan(cache: &Cache, target: &Package) -> Option<Self> {
        let map = STANDARD.decode(target.blocks.as_ref()?).ok()?;
        if !map.len().is_multiple_of(RECORD)
            || map.len() / RECORD > (target.size as usize).div_ceil(MIN)
        {
            return None;
        }
        let bytes = cache.read("base.dmg", MAX_PACKAGE).ok()?;
        let mut source = HashMap::new();
        let mut start = 0;
        while start < bytes.len() {
            let end = start + boundary(&bytes[start..]);
            let digest: [u8; 32] = Sha256::digest(&bytes[start..end]).into();
            source.insert(digest, start..end);
            start = end;
        }
        let mut ranges = BTreeMap::new();
        let mut offset = 0;
        for record in map.as_chunks::<RECORD>().0 {
            let length = u32::from_le_bytes(record[..4].try_into().ok()?) as usize;
            let end = offset + length as u64;
            if length == 0
                || length > MAX
                || end > target.size
                || (length < MIN && end != target.size)
            {
                return None;
            }
            if let Some(range) = source.get(&record[4..])
                && range.len() == length
            {
                ranges.insert(offset, range.clone());
            }
            offset = end;
        }
        // Avoid a fragmented network request for every isolated cache hit.
        let mut runs = Vec::<Range<u64>>::new();
        for (&pos, range) in &ranges {
            let end = pos + range.len() as u64;
            if let Some(last) = runs.last_mut()
                && last.end == pos
            {
                last.end = end;
            } else {
                runs.push(pos..end);
            }
        }
        runs.retain(|run| run.end - run.start >= MAX as u64);
        ranges.retain(|pos, _| runs.iter().any(|run| run.contains(pos)));
        if offset != target.size || ranges.is_empty() {
            return None;
        }
        Some(Self { bytes, ranges })
    }

    pub(super) fn local(&self, offset: u64) -> Option<&[u8]> {
        let (&at, range) = self.ranges.range(..=offset).next_back()?;
        self.bytes[range.clone()]
            .get((offset - at) as usize..)
            .filter(|b| !b.is_empty())
    }

    pub(super) fn next(&self, offset: u64) -> Option<u64> {
        self.ranges.range(offset + 1..).next().map(|(pos, _)| *pos)
    }
}
