use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use semver::Version;
use serde::Deserialize;

pub const MAX_FEED: u64 = 256 * 1024;
pub const MAX_PACKAGE: u64 = 64 * 1024 * 1024;
const PUBLIC_KEY: &str = "MCowBQYDK2VwAyEAfvrLvOdZOAHIXq2vqboun/DIwEdigmDpaBDGRf7Q+kM=";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Catalog {
    format: String,
    pub issued: u64,
    stable: String,
    releases: Vec<Release>,
}
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: String,
}
#[derive(Clone, Debug)]
pub struct Package {
    pub version: Version,
    pub name: String,
    pub size: u64,
    pub hash: String,
}

fn preview(v: &Version) -> bool {
    v.pre
        .as_str()
        .strip_prefix("preview.")
        .and_then(|part| part.parse::<u32>().ok())
        .is_some_and(|n| n > 0)
}
pub fn parse_version(text: &str) -> Result<Version> {
    let v = Version::parse(text)?;
    ensure!(
        v.build.is_empty() && (v.pre.is_empty() || preview(&v)),
        "unsupported Mac version"
    );
    Ok(v)
}

impl Catalog {
    pub fn verify(bytes: &[u8], now: u64) -> Result<Self> {
        let der = STANDARD.decode(PUBLIC_KEY)?;
        let key = VerifyingKey::from_bytes(der.get(12..).context("invalid key")?.try_into()?)?;
        Self::verify_with(bytes, now, &key)
    }
    fn verify_with(bytes: &[u8], now: u64, key: &VerifyingKey) -> Result<Self> {
        ensure!(bytes.len() as u64 <= MAX_FEED);
        let env: Envelope = serde_json::from_slice(bytes)?;
        let sig = Signature::from_slice(&STANDARD.decode(env.signature)?)?;
        key.verify_strict(env.payload.as_bytes(), &sig)?;
        let feed: Self = serde_json::from_str(&env.payload)?;
        ensure!(feed.format == "CoBun/mac/v1" && (1..=101).contains(&feed.releases.len()));
        ensure!(
            feed.issued <= now + 300_000 && now.saturating_sub(feed.issued) <= 30 * 86_400_000,
            "expired or future catalog"
        );
        Ok(feed)
    }

    pub fn choose(&self, current: &Version, arch: &str) -> Result<Package> {
        let mut best: Option<Package> = None;
        let mut stable = false;
        for release in &self.releases {
            let version = parse_version(
                release
                    .tag_name
                    .strip_prefix("cobun-v")
                    .context("tag namespace")?,
            )?;
            ensure!(!release.draft && release.prerelease == preview(&version));
            if release.prerelease {
                if !preview(current)
                    || (version.major, version.minor, version.patch)
                        != (current.major, current.minor, current.patch)
                {
                    continue;
                }
            } else {
                ensure!(
                    !stable && release.tag_name == self.stable,
                    "incorrect stable pointer"
                );
                stable = true;
            }
            let base = format!("CoBun-{version}-macOS-{arch}");
            // A legacy feed may still describe the installed release. Never
            // stage a PKG as a disk image, even when both formats are listed.
            let name = format!("{base}.dmg");
            let Some(a) = release.assets.iter().find(|a| a.name == name).or_else(|| {
                if version > *current {
                    return None;
                }
                release.assets.iter().find(|a| {
                    a.name == format!("{base}.pkg") || a.name == format!("{base}-preview.pkg")
                })
            }) else {
                continue;
            };
            let hash = a.digest.strip_prefix("sha256:").context("digest format")?;
            ensure!(
                hash.len() == 64
                    && hash
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                    && (1..=MAX_PACKAGE).contains(&a.size)
            );
            if best.as_ref().is_none_or(|p| version > p.version) {
                best = Some(Package {
                    version,
                    name: a.name.clone(),
                    size: a.size,
                    hash: hash.to_owned(),
                });
            }
        }
        ensure!(stable, "stable release missing");
        best.context("no Mac package for this architecture")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;
    #[test]
    fn verify_before_selecting() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let release = |v: &str| json!({"tag_name":format!("cobun-v{v}"),"draft":false,"prerelease":v.contains('-'),"assets":[{"name":format!("CoBun-{v}-macOS-arm64.dmg"),"size":42,"digest":format!("sha256:{}","a".repeat(64))}]});
        let payload=json!({"format":"CoBun/mac/v1","issued":1000,"stable":"cobun-v1.0.0","releases":(["1.0.0","1.1.0-preview.2","1.1.0-preview.10","1.2.0-preview.1"].map(release))}).to_string();
        let data=json!({"payload":payload,"signature":STANDARD.encode(key.sign(payload.as_bytes()).to_bytes())}).to_string();
        let read = |s: &str, now| Catalog::verify_with(s.as_bytes(), now, &key.verifying_key());
        let feed = read(&data, 1100).unwrap();
        assert!(read(&data.replace("arm64", "x64"), 1100).is_err());
        assert!(read(&data, 31 * 86_400_000).is_err());
        assert!(Catalog::verify(data.as_bytes(), 1100).is_err());
        let choose = |s| {
            feed.choose(&parse_version(s).unwrap(), "arm64")
                .unwrap()
                .version
                .to_string()
        };
        assert_eq!(choose("0.9.0"), "1.0.0");
        assert_eq!(choose("1.1.0-preview.1"), "1.1.0-preview.10");
        assert_eq!(choose("1.0.0-preview.5"), "1.0.0");
        assert!(
            feed.choose(&parse_version("1.0.0").unwrap(), "x64")
                .is_err()
        );
    }

    #[test]
    fn legacy_pkg_is_never_an_upgrade() {
        let legacy = |suffix: &str| Asset {
            name: format!("CoBun-1.1.1-macOS-arm64.{suffix}"),
            size: 42,
            digest: format!("sha256:{}", "a".repeat(64)),
        };
        let mut feed = Catalog {
            format: "CoBun/mac/v1".into(),
            issued: 1000,
            stable: "cobun-v1.1.1".into(),
            releases: vec![Release {
                tag_name: "cobun-v1.1.1".into(),
                prerelease: false,
                draft: false,
                assets: vec![legacy("pkg")],
            }],
        };
        let old = parse_version("1.0.0").unwrap();
        assert!(feed.choose(&old, "arm64").is_err());
        assert!(
            feed.choose(&parse_version("1.1.1").unwrap(), "arm64")
                .is_ok()
        );
        feed.releases[0].assets.push(legacy("dmg"));
        assert!(feed.choose(&old, "arm64").unwrap().name.ends_with(".dmg"));
    }
}
