use crate::catalog::{Catalog, MAX_FEED, Package};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{
    StatusCode, Url,
    blocking::{Client, Response},
    header::{ACCEPT_ENCODING, CONTENT_RANGE, LOCATION, RANGE},
    redirect::Policy,
};
use semver::Version;
use std::{
    io::Read,
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum Site {
    Github = 0,
    Cnb = 1,
}
pub const SITES: [Site; 2] = [Site::Github, Site::Cnb];
impl Site {
    pub fn other(self) -> Self {
        SITES[1 - self as usize]
    }
    pub fn index(self) -> &'static str {
        match self {
            Self::Github => {
                "https://raw.githubusercontent.com/CoBun-Oven/CoBun/mac-updates/mac.json"
            }
            Self::Cnb => "https://cnb.cool/CoBun-Oven/CoBun/-/git/raw/main/mac.json",
        }
    }
    pub fn url(self, p: &Package) -> String {
        let base = match self {
            Self::Github => "https://github.com/CoBun-Oven/CoBun/releases",
            Self::Cnb => "https://cnb.cool/CoBun-Oven/CoBun/-/releases",
        };
        format!("{base}/download/cobun-v{}/{}", p.version, p.name)
    }
    fn permits(self, url: &Url) -> bool {
        let host = url.host_str().unwrap_or_default();
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && match self {
                Self::Github => matches!(
                    host,
                    "github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                ),
                Self::Cnb => matches!(host, "cnb.cool" | "asset.cnb.cool"),
            }
    }
}

pub struct Http(Client);
pub trait Origin: Sync {
    fn segment(
        &self,
        site: Site,
        p: &Package,
        start: u64,
        end: u64,
        probe: bool,
    ) -> Result<Segment>;
}
pub struct Segment {
    pub body: Box<dyn Read>,
    pub full: bool,
    pub latency: Duration,
}
impl Http {
    pub fn new() -> Result<Self> {
        Ok(Self(
            Client::builder()
                .https_only(true)
                .user_agent("CoBun-Mac-Updater/1")
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .build()?,
        ))
    }
    fn fetch_feed(
        &self,
        site: Site,
        current: &Version,
        arch: &str,
        now: u64,
    ) -> Result<(u64, Package, Vec<u8>)> {
        let response = self
            .0
            .get(site.index())
            .timeout(Duration::from_secs(6))
            .send()?;
        ensure!(response.status() == StatusCode::OK);
        let mut bytes = Vec::new();
        response.take(MAX_FEED + 1).read_to_end(&mut bytes)?;
        let feed = Catalog::verify(&bytes, now)?;
        Ok((feed.issued, feed.choose(current, arch)?, bytes))
    }
    pub fn latest(
        &self,
        current: &Version,
        arch: &str,
        now: u64,
    ) -> Result<(u64, Package, Vec<u8>)> {
        thread::scope(|scope| {
            let tasks =
                SITES.map(|site| scope.spawn(move || self.fetch_feed(site, current, arch, now)));
            tasks
                .into_iter()
                .filter_map(|task| task.join().ok()?.ok())
                .max_by_key(|v| v.0)
                .context("no verified Mac update catalog available")
        })
    }
    fn fetch_range(
        &self,
        site: Site,
        mut url: Url,
        start: u64,
        end: u64,
        timeout: Duration,
    ) -> Result<Response> {
        let started = Instant::now();
        for _ in 0..4 {
            ensure!(site.permits(&url), "unexpected download host");
            let response = self
                .0
                .get(url.clone())
                .header(ACCEPT_ENCODING, "identity")
                .header(RANGE, format!("bytes={start}-{end}"))
                .timeout(
                    timeout
                        .checked_sub(started.elapsed())
                        .context("redirect timeout")?,
                )
                .send()?;
            if !response.status().is_redirection() {
                return Ok(response);
            }
            url = url.join(
                response
                    .headers()
                    .get(LOCATION)
                    .context("no location")?
                    .to_str()?,
            )?;
        }
        bail!("too many redirects")
    }
}

fn check_range(
    status: StatusCode,
    range: Option<&str>,
    len: Option<u64>,
    start: u64,
    end: u64,
    size: u64,
) -> Result<bool> {
    ensure!(start <= end && end < size);
    match status {
        StatusCode::PARTIAL_CONTENT => {
            ensure!(
                range == Some(format!("bytes {start}-{end}/{size}").as_str()),
                "inconsistent range"
            );
            ensure!(
                len.is_none_or(|l| l == end - start + 1),
                "inconsistent length"
            );
            Ok(false)
        }
        StatusCode::OK => {
            ensure!(range.is_none() && len.is_none_or(|l| l == size));
            Ok(true)
        }
        _ => bail!("unexpected HTTP status {status}"),
    }
}
impl Origin for Http {
    fn segment(
        &self,
        site: Site,
        p: &Package,
        start: u64,
        end: u64,
        probe: bool,
    ) -> Result<Segment> {
        let time = Instant::now();
        let response = self.fetch_range(
            site,
            Url::parse(&site.url(p))?,
            start,
            end,
            Duration::from_secs(if probe { 5 } else { 45 }),
        )?;
        let full = check_range(
            response.status(),
            response
                .headers()
                .get(CONTENT_RANGE)
                .map(|v| v.to_str())
                .transpose()?,
            response.content_length(),
            start,
            end,
            p.size,
        )?;
        Ok(Segment {
            body: Box::new(response),
            full,
            latency: time.elapsed(),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges_and_origins() {
        let check = |s, r, l| check_range(s, r, l, 12, 15, 30);
        assert!(!check(StatusCode::PARTIAL_CONTENT, Some("bytes 12-15/30"), Some(4)).unwrap());
        for r in [
            "bytes 0-3/30",
            "bytes 12-15/31",
            "bytes 12-16/30",
            "bytes 12-15/*",
        ] {
            assert!(check(StatusCode::PARTIAL_CONTENT, Some(r), None).is_err());
        }
        assert!(check(StatusCode::OK, None, Some(30)).unwrap());
        assert!(check(StatusCode::OK, None, Some(4)).is_err());
        assert!(check(StatusCode::RANGE_NOT_SATISFIABLE, None, None).is_err());
        for url in [
            "http://asset.cnb.cool",
            "https://cnb.cool.evil.test",
            "https://a@cnb.cool",
            "https://cnb.cool:444/",
            "https://github.com",
        ] {
            assert!(!Site::Cnb.permits(&Url::parse(url).unwrap()));
        }
    }
}
