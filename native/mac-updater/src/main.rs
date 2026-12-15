//! macOS desktop helper. No installation privileges, account credentials or remote executable URLs.
#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
compile_error!("CoBun requires Apple silicon");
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
    let cache = Cache::acquire(PathBuf::from(folder))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let http = Http::new()?;
    let previous = cache
        .read("index.json", MAX_FEED)
        .ok()
        .and_then(|data| Catalog::verify(&data, now).ok());
    let package = match http.latest(&channel, now) {
        Ok((issued, selected, bytes)) => {
            if let Some(prev) = previous
                && prev.issued > issued
            {
                prev.choose(&channel)?
            } else {
                cache.save("index.json", &bytes)?;
                selected
            }
        }
        Err(_) if action == "stage" => previous.context("no signed index")?.choose(&channel)?,
        Err(e) => return Err(e),
    };
    let mut check = json!({
        "currentVersion": version,
        "latestVersion": version,
        "installation": "desktop",
        "updateAvailable": false,
        "releaseUrl": "https://github.com/CoBun-Oven/CoBun/releases"
    });
    let mut path = None;
    if let Some(package) = package {
        if package.version == current {
            transfer::retire(&cache, &package);
        }
        let available = package.version > current;
        if action == "stage" && available {
            path = Some(transfer::stage(&cache, &http, &package, now)?);
        }
        check["latestVersion"] = json!(package.version.to_string());
        check["updateAvailable"] = json!(available);
        check["downloadSha256"] = json!(package.hash);
        check["downloadUrl"] = json!(Site::Github.url(&package));
        check["releaseUrl"] = json!(format!(
            "https://github.com/CoBun-Oven/CoBun/releases/tag/cobun-v{}",
            package.version
        ));
    }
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
