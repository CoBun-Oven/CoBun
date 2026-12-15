use crate::{
    cache::Cache,
    catalog::Package,
    network::{Origin, SITES, Site},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

mod delta;

const SAMPLE: u64 = 64 * 1024;
const BLOCK: u64 = 2 * 1024 * 1024;
const HISTORY: &str = "performance.json";

#[derive(Default, Serialize, Deserialize, Clone, Copy)]
struct Speed {
    at: u64,
    bps: f64,
}
type History = [Speed; 2];

// Estimate end-to-end throughput per block, including redirects and time to headers.
fn estimate(size: u64, latency: Duration, body: Duration, prev: Speed, now: u64) -> f64 {
    let sample = size.min(SAMPLE) as f64 / body.as_secs_f64().max(0.001);
    let predicted =
        size as f64 / (latency.as_secs_f64() * size.div_ceil(BLOCK) as f64 + size as f64 / sample);
    if prev.at <= now && now - prev.at < 7 * 86_400_000 && prev.bps > 0.0 {
        predicted * 0.75 + prev.bps.min(predicted * 4.0) * 0.25
    } else {
        predicted
    }
}

struct Route {
    site: Site,
    alternate_bps: f64,
    slow_blocks: u8,
}

impl Route {
    fn probe(origin: &impl Origin, p: &Package, history: History, now: u64) -> Self {
        let score = |site: Site| -> Result<f64> {
            let count = p.size.min(SAMPLE);
            let probe = origin.segment(site, p, 0, count - 1, true)?;
            let start = Instant::now();
            let bytes = std::io::copy(&mut probe.body.take(count), &mut std::io::sink())?;
            ensure!(bytes == count);
            Ok(estimate(
                p.size,
                probe.latency,
                start.elapsed(),
                history[site as usize],
                now,
            ))
        };
        let [gh, cnb] = thread::scope(|scope| {
            let tasks = SITES.map(|s| scope.spawn(move || score(s)));
            tasks.map(|t| t.join().ok().and_then(Result::ok).unwrap_or(0.0))
        });
        Self {
            site: if gh > cnb { Site::Github } else { Site::Cnb },
            alternate_bps: gh.min(cnb),
            slow_blocks: 0,
        }
    }

    // Permit one speculative switch. Never drift back to a failed mirror on a speed estimate.
    fn observe(&mut self, bps: f64) {
        if bps < 512.0 * 1024.0 && bps * 2.0 < self.alternate_bps {
            self.slow_blocks += 1;
            if self.slow_blocks >= 2 {
                self.switch();
            }
        } else {
            self.slow_blocks = 0;
        }
    }
    fn switch(&mut self) {
        self.site = self.site.other();
        self.alternate_bps = 0.0;
        self.slow_blocks = 0;
    }
}

pub(crate) fn verified(reader: impl Read, p: &Package) -> Result<bool> {
    let mut sha = Sha256::new();
    let count = std::io::copy(&mut reader.take(p.size + 1), &mut sha)?;
    Ok(count == p.size && format!("{:x}", sha.finalize()) == p.hash)
}

fn cached(cache: &Cache, p: &Package) -> bool {
    cache
        .reader("CoBun.dmg")
        .and_then(|file| verified(file, p))
        .unwrap_or(false)
}

// Only retire the exact package known to be installed, never another channel's staged update.
pub fn retire(cache: &Cache, p: &Package) {
    if cached(cache, p) {
        // Keep at most one installed image as the source for the next delta.
        let _ = fs::rename(cache.root.join("CoBun.dmg"), cache.root.join("base.dmg"));
    }
}

fn transfer(
    origin: &impl Origin,
    site: Site,
    p: &Package,
    file: &mut File,
    offset: u64,
    end: u64,
) -> Result<u64> {
    let response = origin.segment(site, p, offset, end, false)?;
    if response.full {
        // A server that ignores Range must never append an entire package to the saved prefix.
        let mut complete = Vec::new();
        response.body.take(p.size + 1).read_to_end(&mut complete)?;
        ensure!(verified(&complete[..], p)?, "invalid full response");
        file.rewind()?;
        file.write_all(&complete)?;
        return Ok(p.size);
    }
    file.seek(SeekFrom::Start(offset))?;
    let expected = end - offset + 1;
    let mut limited = response.body.take(expected + 1);
    let mut left = expected;
    let mut buffer = [0; 64 * 1024];
    while left > 0 {
        let n = limited.read(&mut buffer)?;
        ensure!(n > 0, "short range body");
        if n as u64 > left {
            file.set_len(offset)?;
            bail!("oversized range")
        }
        file.write_all(&buffer[..n])?;
        left -= n as u64;
    }
    if limited.read(&mut buffer)? != 0 {
        file.set_len(offset)?;
        bail!("oversized range")
    }
    Ok(expected)
}

pub fn stage(cache: &Cache, origin: &impl Origin, p: &Package, now: u64) -> Result<PathBuf> {
    let dest = cache.root.join("CoBun.dmg");
    if cached(cache, p) {
        return Ok(dest);
    }
    let (path, mut file) = cache.partial(&p.hash)?;
    if file.metadata()?.len() > p.size {
        file.set_len(0)?
    }
    let mut history: History = cache
        .read(HISTORY, 2048)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default();
    let mut route = Route::probe(origin, p, history, now);
    let mut reuse = delta::Reuse::plan(cache, p);
    let mut failures = 0;
    let mut repairs = 0;
    let started = Instant::now();
    loop {
        ensure!(
            started.elapsed() < Duration::from_secs(600),
            "transfer deadline"
        );
        let offset = file.metadata()?.len();
        if offset == p.size {
            file.sync_all()?;
            file.rewind()?;
            if verified(&file, p)? {
                ensure!(fs::symlink_metadata(&path)?.is_file());
                fs::rename(&path, &dest)?;
                let _ = cache.save(HISTORY, &serde_json::to_vec(&history)?);
                return Ok(dest);
            }
            file.set_len(0)?;
            if repairs >= 2 {
                bail!("package failed SHA-256 verification")
            }
            repairs += 1;
            reuse = None;
            route.switch();
            continue;
        }
        let mut limit = (offset + BLOCK).min(p.size);
        if let Some(plan) = &reuse {
            if let Some(bytes) = plan.local(offset) {
                file.seek(SeekFrom::Start(offset))?;
                file.write_all(bytes)?;
                continue;
            }
            limit = plan.next(offset).unwrap_or(limit).min(limit);
        }
        let start = Instant::now();
        let site = route.site;
        match transfer(origin, site, p, &mut file, offset, limit - 1) {
            Ok(n) => {
                file.sync_data()?;
                failures = 0;
                let speed = n as f64 / start.elapsed().as_secs_f64().max(0.001);
                route.observe(speed);
                let prev = history[site as usize];
                history[site as usize] = Speed {
                    at: now,
                    bps: if prev.at == now {
                        prev.bps * 0.6 + speed * 0.4
                    } else {
                        speed
                    },
                };
            }
            Err(error) => {
                file.sync_data()?;
                failures += 1;
                if failures >= 4 {
                    return Err(error).context("download interrupted; partial retained");
                }
                route.switch();
                if failures >= 2 {
                    thread::sleep(Duration::from_millis(200))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
