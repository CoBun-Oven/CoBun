//! Same-volume macOS upgrade. The GUI stays alive until the signed image
//! has been copied, checked and detached. No script in the download is run.
use crate::{
    cache::Cache,
    catalog::{Catalog, MAX_FEED, Package, parse_version},
    transfer,
};
use anyhow::{Context, Result, ensure};
use std::{
    env,
    ffi::CString,
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, PermissionsExt},
        io::OwnedFd,
        net::UnixStream,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tempfile::{Builder, TempDir};

fn checked(command: &mut Command) -> Result<()> {
    ensure!(
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()?
            .success(),
        "macOS tool failed"
    );
    Ok(())
}

// Our release builds ship one thin, little-endian Mach-O per CPU. Read the
// fixed header here so ordinary Macs never require Xcode's lipo shim.
fn native_executable(mut file: impl Read) -> Result<()> {
    const MH_MAGIC_64: u32 = 0xfeed_facf;
    const MH_EXECUTE: u32 = 2;
    const CPU_TYPE: u32 = if cfg!(target_arch = "aarch64") {
        0x0100_000c // CPU_TYPE_ARM64
    } else {
        0x0100_0007 // CPU_TYPE_X86_64
    };
    let mut header = [0; 32];
    file.read_exact(&mut header)?;
    ensure!(header[..4] == MH_MAGIC_64.to_le_bytes());
    ensure!(header[4..8] == CPU_TYPE.to_le_bytes());
    ensure!(header[12..16] == MH_EXECUTE.to_le_bytes());
    Ok(())
}

fn identity(app: &Path, version: &str) -> Result<()> {
    ensure!(fs::symlink_metadata(app)?.is_dir());
    for (key, expected) in [
        ("CFBundleIdentifier", "com.cobun-oven.desktop.local"),
        ("CFBundleExecutable", "CoBun"),
        ("CoBunSemanticVersion", version),
    ] {
        let value = Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw", "-o", "-"])
            .arg(app.join("Contents/Info.plist"))
            .output()?;
        ensure!(value.status.success() && std::str::from_utf8(&value.stdout)?.trim() == expected);
    }
    for name in ["CoBun", "node", "cobun-updater"] {
        let path = app.join("Contents/MacOS").join(name);
        let meta = fs::symlink_metadata(&path)?;
        ensure!(meta.is_file() && meta.mode() & 0o111 != 0 && path.canonicalize()? == path);
        native_executable(File::open(path)?)?;
    }
    Ok(())
}

fn prepare(cache: &Cache, package: &Package, parent: &Path) -> Result<TempDir> {
    // Snapshot the cache inside a private directory before hashing. A cache
    // replacement during verification cannot change the bytes hdiutil sees.
    let scratch = Builder::new()
        .prefix(".CoBun-update-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent.canonicalize()?)?;
    let image = scratch.path().join("CoBun.dmg");
    let mut source = cache.reader("CoBun.dmg")?.take(package.size + 1);
    let mut copy = File::create_new(&image)?;
    io::copy(&mut source, &mut copy)?;
    drop(copy);
    ensure!(transfer::verified(File::open(&image)?, package)?);
    let mount = Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()?;
    checked(
        Command::new("/usr/bin/hdiutil")
            .args([
                "attach",
                "-readonly",
                "-nobrowse",
                "-noautoopen",
                "-mountpoint",
            ])
            .arg(mount.path())
            .arg(&image),
    )?;
    let candidate = scratch.path().join("CoBun.app");
    let result = (|| -> Result<()> {
        let source = mount.path().join("CoBun.app");
        ensure!(fs::symlink_metadata(&source)?.is_dir());
        checked(Command::new("/usr/bin/ditto").arg(source).arg(&candidate))
    })();
    checked(
        Command::new("/usr/bin/hdiutil")
            .arg("detach")
            .arg(mount.path()),
    )
    .or_else(|_| {
        checked(
            Command::new("/usr/bin/hdiutil")
                .args(["detach", "-force"])
                .arg(mount.path()),
        )
    })?;
    result?;
    fs::remove_file(image)?;
    identity(&candidate, &package.version.to_string())?;
    checked(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(&candidate),
    )?;
    Ok(scratch)
}

fn swap(a: &Path, b: &Path) -> Result<()> {
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // SAFETY: both C strings live for the call. RENAME_SWAP is atomic and
    // fails without deleting either directory on unsupported filesystems.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

fn commit(app: &Path, staging: TempDir, launch: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    let other = staging.path().join("CoBun.app");
    swap(app, &other)?;
    // From this point the directory holds the only backup. Do not delete
    // it if the rollback itself fails, including on an interrupted run.
    let backup = staging.keep();
    if let Err(error) = launch(app) {
        swap(app, &other).context("rollback failed, original preserved")?;
        let _ = fs::remove_dir_all(backup);
        return Err(error);
    }
    let _ = fs::remove_dir_all(backup);
    Ok(())
}

fn launch(app: &Path) -> Result<()> {
    let (mut status, child) = UnixStream::pair()?;
    status.set_read_timeout(Some(Duration::from_secs(90)))?;
    let mut process = Command::new(app.join("Contents/MacOS/CoBun"))
        .arg("--confirm-update")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::from(OwnedFd::from(child)))
        .stderr(Stdio::null())
        .spawn()?;
    let mut ready = [0; 5];
    if status.read_exact(&mut ready).is_err() || &ready != b"ready" || process.try_wait()?.is_some()
    {
        let _ = process.kill();
        let _ = process.wait();
        anyhow::bail!("new workspace did not start");
    }
    Ok(())
}

pub fn apply(version: &str, folder: &str, target: &str, hash: &str) -> Result<()> {
    let parent_pid = unsafe { libc::getppid() };
    ensure!(parent_pid > 1 && unsafe { libc::geteuid() } != 0);
    let exe = env::current_exe()?.canonicalize()?;
    let app = exe.ancestors().nth(3).context("bundle")?;
    let home = PathBuf::from(env::var_os("HOME").context("home")?);
    ensure!(
        app == Path::new("/Applications/CoBun.app") || app == home.join("Applications/CoBun.app")
    );
    ensure!(exe == app.join("Contents/MacOS/cobun-updater"));
    let root = home.join("Library/Caches/CoBunDesktopUpdates");
    ensure!(root == Path::new(folder) && root.canonicalize()? == root);
    let cache = Cache::acquire(root)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    let catalog = Catalog::verify(&cache.read("index.json", MAX_FEED)?, now)?;
    let current = parse_version(version)?;
    let package = catalog.choose(
        &current,
        if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        },
    )?;
    ensure!(
        package.version > current && package.version.to_string() == target && package.hash == hash
    );
    identity(app, version)?;
    let staging = prepare(&cache, &package, app.parent().context("install directory")?)?;
    io::stdout().write_all(b"ready")?;
    io::stdout().flush()?;
    let mut confirm = [0];
    io::stdin().read_exact(&mut confirm)?;
    ensure!(confirm == [1]);
    let start = Instant::now();
    while unsafe { libc::getppid() } == parent_pid {
        ensure!(start.elapsed() < Duration::from_secs(30));
        thread::sleep(Duration::from_millis(100));
    }
    let result = identity(app, version).and_then(|_| commit(app, staging, launch));
    if result.is_err() {
        let _ = Command::new("/usr/bin/open")
            .arg(app)
            .args(["--args", "--update-rolled-back"])
            .status();
    } else {
        transfer::retire(&cache, &package);
    }
    result
}

#[cfg(test)]
mod tests;
