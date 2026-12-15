use anyhow::{Result, ensure};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

/// Each helper holds an exclusive advisory lock, released by the OS even on forced exit.
pub struct Cache {
    pub root: PathBuf,
    _lock: File,
}
fn open(path: &Path, write: bool) -> Result<File> {
    let f = OpenOptions::new()
        .read(true)
        .write(write)
        .create(write)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let m = f.metadata()?;
    ensure!(
        m.is_file() && m.nlink() == 1 && m.uid() == unsafe { libc::geteuid() },
        "unsafe cache entry"
    );
    Ok(f)
}
impl Cache {
    pub fn acquire(root: PathBuf) -> Result<Self> {
        ensure!(root.is_absolute());
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)?;
        let meta = fs::symlink_metadata(&root)?;
        ensure!(
            meta.is_dir() && meta.mode() & 0o022 == 0 && meta.uid() == unsafe { libc::geteuid() },
            "unsafe update cache"
        );
        let lock = open(&root.join(".lock"), true)?;
        lock.try_lock()?;
        Ok(Self { root, _lock: lock })
    }
    pub fn partial(&self, hash: &str) -> Result<(PathBuf, File)> {
        let name = format!("{hash}.part");
        for entry in fs::read_dir(&self.root)? {
            let e = entry?;
            let n = e.file_name();
            if let Some(s) = n.to_str().and_then(|s| s.strip_suffix(".part"))
                && s.len() == 64
                && s.bytes().all(|b| b.is_ascii_hexdigit())
                && s != hash
                && e.file_type()?.is_file()
            {
                fs::remove_file(e.path())?;
            }
        }
        let path = self.root.join(name);
        let file = open(&path, true)?;
        Ok((path, file))
    }
    pub fn reader(&self, name: &str) -> Result<File> {
        open(&self.root.join(name), false)
    }
    pub fn read(&self, name: &str, max: u64) -> Result<Vec<u8>> {
        let file = self.reader(name)?;
        let mut data = Vec::new();
        file.take(max + 1).read_to_end(&mut data)?;
        ensure!(data.len() as u64 <= max);
        Ok(data)
    }
    pub fn save(&self, name: &str, data: &[u8]) -> Result<()> {
        let mut f = NamedTempFile::new_in(&self.root)?;
        f.write_all(data)?;
        f.as_file().sync_all()?;
        f.persist(self.root.join(name))?;
        Ok(())
    }
}
