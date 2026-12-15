use crate::{
    cache::Cache,
    catalog::{MAX_PACKAGE, Package},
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

const SAMPLE: u64 = 64 * 1024;
const BLOCK: u64 = 2 * 1024 * 1024;
const HISTORY: &str = "performance.json";

#[derive(Default, Serialize, Deserialize, Clone, Copy)]
struct Speed {
    at: u64,
    bps: f64,
}
type History = [Speed; 2];

fn rank(origin: &impl Origin, p: &Package, history: History, now: u64) -> Site {
    // Compare predicted transfer times. The previous week of results contributes at most 25%.
    let score = |site: Site| -> Result<f64> {
        let count = p.size.min(SAMPLE);
        let start = Instant::now();
        let probe = origin.segment(site, p, 0, count - 1, true)?;
        let duration = start.elapsed();
        let bytes = std::io::copy(&mut probe.body.take(count), &mut std::io::sink())?;
        ensure!(bytes == count);
        let body = start
            .elapsed()
            .saturating_sub(duration)
            .as_secs_f64()
            .max(0.001);
        let mut bps = count as f64 / body;
        let prev = history[site as usize];
        if now.saturating_sub(prev.at) < 7 * 86_400_000 && prev.bps > 0.0 {
            bps = bps * 0.75 + prev.bps.min(bps * 4.0) * 0.25;
        }
        Ok(probe.latency.as_secs_f64() * p.size.div_ceil(BLOCK) as f64 + p.size as f64 / bps)
    };
    thread::scope(|scope| {
        let tasks = SITES.map(|s| scope.spawn(move || score(s)));
        let [gh, cnb] = tasks.map(|t| t.join().ok().and_then(Result::ok).unwrap_or(f64::INFINITY));
        if gh < cnb { Site::Github } else { Site::Cnb }
    })
}

fn matches(bytes: &[u8], p: &Package) -> bool {
    bytes.len() as u64 == p.size && format!("{:x}", Sha256::digest(bytes)) == p.hash
}

fn transfer(
    origin: &impl Origin,
    site: Site,
    p: &Package,
    file: &mut File,
    offset: u64,
) -> Result<u64> {
    let end = (offset + BLOCK).min(p.size) - 1;
    let response = origin.segment(site, p, offset, end, false)?;
    if response.full {
        // A server that ignores Range must never append an entire package to the saved prefix.
        let mut complete = Vec::new();
        response.body.take(p.size + 1).read_to_end(&mut complete)?;
        ensure!(matches(&complete, p), "invalid full response");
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
        ensure!(n > 0 && n as u64 <= left, "incorrect range body");
        file.write_all(&buffer[..n])?;
        left -= n as u64;
    }
    ensure!(limited.read(&mut buffer)? == 0, "oversized range");
    Ok(expected)
}

pub fn stage(cache: &Cache, origin: &impl Origin, p: &Package, now: u64) -> Result<PathBuf> {
    let dest = cache.root.join("CoBun.pkg");
    if cache
        .read("CoBun.pkg", MAX_PACKAGE)
        .is_ok_and(|b| matches(&b, p))
    {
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
    let mut site = rank(origin, p, history, now);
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
            let mut sha = Sha256::new();
            let count = std::io::copy(&mut (&file).take(p.size + 1), &mut sha)?;
            if count == p.size && format!("{:x}", sha.finalize()) == p.hash {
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
            site = site.other();
            continue;
        }
        let start = Instant::now();
        match transfer(origin, site, p, &mut file, offset) {
            Ok(n) => {
                file.sync_data()?;
                failures = 0;
                let speed = n as f64 / start.elapsed().as_secs_f64().max(0.001);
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
                site = site.other();
                if failures >= 2 {
                    thread::sleep(Duration::from_millis(200))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
