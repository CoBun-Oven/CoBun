//! macOS desktop helper. No installation privileges, account credentials or remote executable URLs.
mod cache;
mod catalog;
#[cfg(target_os = "macos")]
mod install;
mod network;
mod transfer;

use anyhow::{Context, Result, ensure};
use cache::Cache;
use catalog::{Catalog, MAX_FEED, parse_version};
use network::{Http, Site};
use serde_json::json;
use std::{
    env,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let (stable_only, args) = match args.strip_suffix(&[String::from("--stable")]) {
        Some(args) => (true, args),
        None => (false, args.as_slice()),
    };
    #[cfg(target_os = "macos")]
    if let [action, version, folder, target, hash] = args
        && action == "apply"
        && !stable_only
    {
        return install::apply(version, folder, target, hash);
    }
    let [action, version, folder] = args else {
        anyhow::bail!("usage: cobun-updater check|stage version cache [--stable]")
    };
    ensure!(matches!(action.as_str(), "check" | "stage"));
    let current = parse_version(version)?;
    let mut channel = current.clone();
    if stable_only {
        channel.pre = semver::Prerelease::EMPTY;
    }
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
    let package = match http.latest(&channel, arch, now) {
        Ok((issued, selected, bytes)) => {
            if let Some(prev) = previous
                && prev.issued > issued
            {
                prev.choose(&channel, arch)?
            } else {
                cache.save("index.json", &bytes)?;
                selected
            }
        }
        Err(_) if action == "stage" => previous
            .context("no signed index")?
            .choose(&channel, arch)?,
        Err(e) => return Err(e),
    };
    if package.version == current {
        transfer::retire(&cache, &package);
    }
    let available = package.version > current;
    let path = if action == "stage" && available {
        Some(transfer::stage(&cache, &http, &package, now)?)
    } else {
        None
    };
    let check = json!({
        "latestVersion": package.version.to_string(),
        "currentVersion": version,
        "installation": "desktop",
        "updateAvailable": available,
        "downloadSha256": package.hash,
        "downloadUrl": Site::Github.url(&package),
        "releaseUrl": format!("https://github.com/CoBun-Oven/CoBun/releases/tag/cobun-v{}",package.version)
    });
    println!(
        "{}",
        json!({"schemaVersion":1,"check":check,"installerPath":path})
    );
    Ok(())
}
fn main() {
    if run().is_err() {
        eprintln!("Unable to verify or prepare the Mac update.");
        std::process::exit(1)
    }
}
