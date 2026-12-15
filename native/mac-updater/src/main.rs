//! macOS desktop helper. No installation privileges, account credentials or remote executable URLs.
mod cache;
mod catalog;
mod network;
mod transfer;

use anyhow::{Context, Result, ensure};
use cache::Cache;
use catalog::{Catalog, MAX_FEED, parse_version};
use network::Http;
use serde_json::json;
use std::{
    env,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [action, version, folder] = args.as_slice() else {
        anyhow::bail!("usage: cobun-updater check|stage version cache")
    };
    ensure!(matches!(action.as_str(), "check" | "stage"));
    let current = parse_version(version)?;
    let arch = match env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => anyhow::bail!("unsupported architecture"),
    };
    let cache = Cache::acquire(PathBuf::from(folder))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let http = Http::new()?;
    let previous = cache
        .read("index.json", MAX_FEED)
        .ok()
        .and_then(|data| Catalog::verify(&data, now).ok());
    let package = match http.latest(&current, arch, now) {
        Ok((issued, selected, bytes)) => {
            if let Some(prev) = previous
                && prev.issued > issued
            {
                prev.choose(&current, arch)?
            } else {
                cache.save("index.json", &bytes)?;
                selected
            }
        }
        Err(_) if action == "stage" => previous
            .context("no signed index")?
            .choose(&current, arch)?,
        Err(e) => return Err(e),
    };
    let available = package.version > current;
    let path = if action == "stage" && available {
        Some(transfer::stage(&cache, &http, &package, now)?)
    } else {
        None
    };
    println!(
        "{}",
        json!({"schemaVersion":1,"check":{
        "latestVersion":package.version.to_string(),"currentVersion":version,"installation":"desktop",
        "updateAvailable":available,"downloadSha256":package.hash
    },"installerPath":path})
    );
    Ok(())
}
fn main() {
    if run().is_err() {
        eprintln!("Unable to verify or prepare the Mac update.");
        std::process::exit(1)
    }
}
