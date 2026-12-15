use super::*;
use crate::network::{Http, Segment};
use std::{io::Cursor, os::unix::fs::symlink, sync::Mutex};
use tempfile::tempdir;

fn package(data: &[u8]) -> Package {
    Package {
        version: "1.0.0".parse().unwrap(),
        name: "test.dmg".into(),
        size: data.len() as u64,
        blocks: None,
        hash: format!("{:x}", Sha256::digest(data)),
    }
}
enum Mode {
    Normal,
    Drop,
    Offline,
    Bad,
    Full,
    BadPrimary,
}
struct Mirror {
    mode: Mode,
    data: Vec<u8>,
    calls: Mutex<Vec<(Site, u64)>>,
}
impl Mirror {
    fn new(mode: Mode) -> Self {
        Self {
            mode,
            data: (0..150_123).map(|i| (i % 197) as u8).collect(),
            calls: Mutex::default(),
        }
    }
}
impl Origin for Mirror {
    fn segment(
        &self,
        site: Site,
        _: &Package,
        start: u64,
        end: u64,
        probe: bool,
    ) -> Result<Segment> {
        let mut full = false;
        let mut bytes = self.data[start as usize..=end as usize].to_vec();
        if !probe {
            self.calls.lock().unwrap().push((site, start));
            match self.mode {
                Mode::Offline if start > 0 => bail!("offline"),
                Mode::Drop | Mode::Offline if start == 0 => bytes.truncate(105_087),
                Mode::Bad => bytes.fill(0),
                Mode::BadPrimary if site == Site::Github => bytes.fill(0),
                Mode::Full => {
                    full = true;
                    bytes = self.data.clone();
                }
                _ => (),
            }
        }
        Ok(Segment {
            full,
            body: Box::new(Cursor::new(bytes)),
            latency: Duration::from_secs(if site == Site::Github { 0 } else { 3 }),
        })
    }
}
#[test]
fn resumes_exact_byte_and_reuses_verified_result() -> Result<()> {
    let d = tempdir()?;
    let cache = Cache::acquire(d.path().into())?;
    let mirror = Mirror::new(Mode::Drop);
    let p = package(&mirror.data);
    for _ in 0..2 {
        assert_eq!(fs::read(stage(&cache, &mirror, &p, 1)?)?, mirror.data);
    }
    assert_eq!(
        *mirror.calls.lock().unwrap(),
        [(Site::Github, 0), (Site::Cnb, 105_087)]
    );
    Ok(())
}
#[test]
fn interrupted_stage_retains_prefix_across_restarts() -> Result<()> {
    let d = tempdir()?;
    let mirror = Mirror::new(Mode::Offline);
    let p = package(&mirror.data);
    let cache = Cache::acquire(d.path().into())?;
    cache.save("CoBun.dmg", b"previous")?;
    assert!(stage(&cache, &mirror, &p, 1).is_err());
    assert_eq!(cache.read("CoBun.dmg", 100)?, b"previous");
    drop(cache);
    let next = Cache::acquire(d.path().into())?;
    let recovered = Mirror::new(Mode::Normal);
    assert_eq!(fs::read(stage(&next, &recovered, &p, 2)?)?, mirror.data);
    assert_eq!(*recovered.calls.lock().unwrap(), [(Site::Github, 105_087)]);
    Ok(())
}
#[test]
fn handles_ignored_range_and_corrupt_prefix() -> Result<()> {
    for mode in [Mode::Full, Mode::Normal, Mode::BadPrimary] {
        let d = tempdir()?;
        let cache = Cache::acquire(d.path().into())?;
        let mirror = Mirror::new(mode);
        let p = package(&mirror.data);
        cache.partial(&p.hash)?.1.write_all(b"broken")?;
        assert_eq!(fs::read(stage(&cache, &mirror, &p, 2)?)?, mirror.data);
        let calls = mirror.calls.lock().unwrap();
        if matches!(mirror.mode, Mode::Full) {
            assert_eq!(calls.len(), 1);
        } else {
            assert_eq!(calls[1], (Site::Cnb, 0));
        }
    }
    Ok(())
}
#[test]
fn never_publishes_bad_data() -> Result<()> {
    let d = tempdir()?;
    let cache = Cache::acquire(d.path().into())?;
    let mirror = Mirror::new(Mode::Bad);
    let p = package(&mirror.data);
    assert!(stage(&cache, &mirror, &p, 1).is_err());
    assert!(!cache.root.join("CoBun.dmg").exists());
    Ok(())
}
#[test]
fn rejects_concurrent_writers_and_links() -> Result<()> {
    let d = tempdir()?;
    let cache = Cache::acquire(d.path().into())?;
    assert!(Cache::acquire(d.path().into()).is_err());
    let target = d.path().join("protected");
    fs::write(&target, b"untouched")?;
    let hash = "a".repeat(64);
    let path = d.path().join(format!("{hash}.part"));
    symlink(&target, &path)?;
    assert!(cache.partial(&hash).is_err());
    fs::remove_file(&path)?;
    fs::hard_link(&target, &path)?;
    assert!(cache.partial(&hash).is_err());
    assert_eq!(fs::read(target)?, b"untouched");
    Ok(())
}

// Only the interruption and the initial preference are synthetic. Both byte streams
// come from the public services and must pass real range and signature checks.
struct Cutover<'a> {
    http: &'a Http,
    first: Site,
    split: u64,
    calls: Mutex<Vec<(Site, u64)>>,
}
impl Origin for Cutover<'_> {
    fn segment(
        &self,
        site: Site,
        p: &Package,
        start: u64,
        end: u64,
        probe: bool,
    ) -> Result<Segment> {
        if probe && site != self.first {
            bail!("start on the requested mirror")
        }
        if !probe {
            self.calls.lock().unwrap().push((site, start));
        }
        let mut s = self.http.segment(site, p, start, end, probe)?;
        ensure!(!s.full);
        if !probe && site == self.first && (start..=end).contains(&self.split) {
            s.body = Box::new(s.body.take(self.split - start));
        }
        Ok(s)
    }
}
#[test]
#[ignore = "downloads two signed Mac packages from public mirrors"]
fn live_cutover() -> Result<()> {
    let http = Http::new()?;
    let now = std::time::UNIX_EPOCH.elapsed()?.as_millis() as u64;
    let (_, p, _) = http.latest(&"1.1.1".parse()?, now)?;
    let p = p.expect("published disk image");
    for first in SITES {
        let d = tempdir()?;
        let cache = Cache::acquire(d.path().into())?;
        let split = p.size * 7 / 10;
        let service = Cutover {
            http: &http,
            first,
            split,
            calls: Mutex::default(),
        };
        let path = stage(&cache, &service, &p, now)?;
        assert!(verified(File::open(path)?, &p)?);
        let calls = service.calls.lock().unwrap();
        assert_eq!(calls[0], (first, 0));
        assert!(calls.contains(&(first.other(), split)), "{calls:?}");
        println!(
            "{first:?} -> {:?} at {split}/{} SHA-256 {}",
            first.other(),
            p.size,
            p.hash
        );
    }
    Ok(())
}

#[test]
fn weights_latency_and_recent_history_and_avoids_flapping() {
    let rate = |ms, prev| {
        estimate(
            BLOCK * 20,
            Duration::from_millis(ms),
            Duration::from_millis(100),
            prev,
            900_000_000,
        )
    };
    let base = rate(10, Speed::default());
    assert!(base > rate(200, Speed::default()));
    assert_eq!(base, rate(10, Speed { at: 1, bps: 500.0 }));
    assert!(
        base > rate(
            10,
            Speed {
                at: 899_000_000,
                bps: 500.0
            }
        )
    );
    let mut route = Route {
        site: Site::Cnb,
        alternate_bps: base,
        slow_blocks: 0,
    };
    route.observe(100_000.);
    route.observe(800_000.);
    route.observe(120_000.);
    assert_eq!(route.site, Site::Cnb);
    route.observe(140_000.);
    assert_eq!(route.site, Site::Github);
    for _ in 0..10 {
        route.observe(10_000.);
    }
    assert_eq!(route.site, Site::Github);
}

#[test]
fn retires_only_matching_packages() -> Result<()> {
    let d = tempdir()?;
    let cache = Cache::acquire(d.path().into())?;
    cache.save("CoBun.dmg", b"new")?;
    retire(&cache, &package(b"old"));
    assert_eq!(cache.read("CoBun.dmg", 10)?, b"new");
    retire(&cache, &package(b"new"));
    assert!(!d.path().join("CoBun.dmg").exists());
    assert_eq!(cache.read("base.dmg", 10)?, b"new");
    Ok(())
}

struct Counted {
    data: Vec<u8>,
    downloaded: std::sync::atomic::AtomicU64,
}
impl Origin for Counted {
    fn segment(&self, _: Site, _: &Package, start: u64, end: u64, _: bool) -> Result<Segment> {
        self.downloaded
            .fetch_add(end - start + 1, std::sync::atomic::Ordering::Relaxed);
        Ok(Segment {
            full: false,
            body: Box::new(Cursor::new(
                self.data[start as usize..=end as usize].to_vec(),
            )),
            latency: Duration::ZERO,
        })
    }
}

fn exercise_delta(previous: &[u8], target: Vec<u8>, map: String) -> Result<u64> {
    let d = tempdir()?;
    let cache = Cache::acquire(d.path().into())?;
    cache.save("base.dmg", previous)?;
    let mut p = package(&target);
    p.blocks = Some(map);
    let mirror = Counted {
        data: target,
        downloaded: 0.into(),
    };
    let result = stage(&cache, &mirror, &p, 1)?;
    assert!(verified(File::open(result)?, &p)?);
    Ok(mirror.downloaded.into_inner())
}

#[test]
fn block_map_matches_js_and_recovers_from_invalid_hints() -> Result<()> {
    let mut seed = 1u32;
    let bytes: Vec<u8> = (0..1024 * 1024)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect();
    let map = include_str!("../../../../scripts/testing/mac-block-map.fixture").trim();
    let mut previous = bytes.clone();
    previous[0] ^= 1;
    let size = bytes.len() as u64;
    assert!(exercise_delta(&previous, bytes.clone(), map.into())? < size / 2);
    assert!(exercise_delta(&previous, bytes.clone(), "bad!".into())? >= size);
    let mut modified = bytes.clone();
    modified[bytes.len() / 2] ^= 1;
    // Even if a valid map is bound to the wrong bytes, retry without local reuse.
    assert!(exercise_delta(&bytes, modified, map.into())? >= size);
    Ok(())
}

#[test]
#[ignore = "requires two real packaged disk images and the JS block map"]
fn packaged_delta() -> Result<()> {
    let old = fs::read(std::env::var("COBUN_PREVIOUS_DMG")?)?;
    let target = fs::read(std::env::var("COBUN_TEST_DMG")?)?;
    let map = fs::read_to_string(std::env::var("COBUN_TEST_MAP")?)?;
    let size = target.len();
    let transferred = exercise_delta(&old, target, map.trim().into())?;
    println!("Transferred {transferred} of {size} bytes including probes");
    Ok(())
}
