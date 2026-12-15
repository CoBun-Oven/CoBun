use super::*;
use sha2::{Digest, Sha256};

#[test]
fn failed_launch_restores_entire_original() -> Result<()> {
    let root = tempfile::tempdir()?;
    let app = root.path().join("CoBun.app");
    fs::create_dir(&app)?;
    fs::write(app.join("original"), "old")?;
    for fail in [true, false] {
        let tmp = tempfile::tempdir_in(root.path())?;
        fs::create_dir(tmp.path().join("CoBun.app"))?;
        fs::write(tmp.path().join("CoBun.app/new"), "new")?;
        let result = commit(&app, tmp, |app| {
            assert!(app.join("new").exists() && !app.join("original").exists());
            ensure!(!fail);
            Ok(())
        });
        assert_eq!(result.is_err(), fail);
        assert_eq!(app.join("original").exists(), fail);
        assert_eq!(app.join("new").exists(), !fail);
        assert_eq!(fs::read_dir(root.path())?.count(), 1);
    }
    Ok(())
}

#[test]
#[ignore = "requires a built image"]
fn verified_image_and_rollback() -> Result<()> {
    let file = PathBuf::from(env::var("COBUN_TEST_DMG")?);
    let data = fs::read(&file)?;
    let root = tempfile::tempdir()?;
    let cache = Cache::acquire(root.path().join("cache"))?;
    let package = Package {
        version: parse_version(&env::var("COBUN_TEST_VERSION")?)?,
        name: file.file_name().unwrap().to_string_lossy().into_owned(),
        size: data.len() as u64,
        hash: format!("{:x}", Sha256::digest(&data)),
    };
    cache.save("CoBun.dmg", b"tampered")?;
    assert!(prepare(&cache, &package, root.path()).is_err());
    cache.save("CoBun.dmg", &data)?;
    let staged = prepare(&cache, &package, root.path())?;
    assert_eq!(fs::metadata(staged.path())?.mode() & 0o777, 0o700);
    let app = root.path().join("CoBun.app");
    fs::create_dir(&app)?;
    fs::write(app.join("old"), "previous")?;
    assert!(
        commit(&app, staged, |new| {
            assert!(new.join("Contents/MacOS/node").is_file());
            anyhow::bail!("simulated launch failure")
        })
        .is_err()
    );
    assert_eq!(fs::read_to_string(app.join("old"))?, "previous");
    Ok(())
}

#[test]
fn rejects_wrong_architecture_and_non_executables() -> Result<()> {
    let mut header = [0_u8; 32];
    header[..4].copy_from_slice(&0xfeed_facf_u32.to_le_bytes());
    header[4..8].copy_from_slice(&0x0100_000c_u32.to_le_bytes());
    header[12] = 2;
    assert_eq!(
        native_executable(&header[..]).is_ok(),
        cfg!(target_arch = "aarch64")
    );
    header[4] = 7;
    assert_eq!(
        native_executable(&header[..]).is_ok(),
        cfg!(target_arch = "x86_64")
    );
    header[12] = 6;
    assert!(native_executable(&header[..]).is_err());
    assert!(native_executable(&header[..10]).is_err());
    Ok(())
}
