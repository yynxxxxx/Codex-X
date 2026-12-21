use crate::error::{CodexxError, Result};
use chrono::Local;
use serde_json::Value;
use std::fs;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use toml_edit::DocumentMut;

pub(crate) fn io_err(path: &Path, source: std::io::Error) -> CodexxError {
    CodexxError::Io {
        path: path.display().to_string(),
        source,
    }
}

pub(crate) fn json_err(path: &Path, source: serde_json::Error) -> CodexxError {
    CodexxError::Json {
        path: path.display().to_string(),
        source,
    }
}

#[cfg(target_os = "windows")]
fn metadata_is_file_link(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::FileTypeExt;
    metadata.file_type().is_symlink_file()
}

#[cfg(not(target_os = "windows"))]
fn metadata_is_file_link(_metadata: &fs::Metadata) -> bool {
    false
}

#[cfg(target_os = "windows")]
fn metadata_is_directory_link(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::FileTypeExt;
    metadata.file_type().is_symlink_dir()
}

#[cfg(not(target_os = "windows"))]
fn metadata_is_directory_link(_metadata: &fs::Metadata) -> bool {
    false
}

fn metadata_is_directory_entry(metadata: &fs::Metadata) -> bool {
    metadata.is_dir() && !metadata_is_directory_link(metadata)
}

pub(crate) fn directory_exists(path: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    metadata_is_directory_entry(&metadata)
        || (!metadata_is_file_link(&metadata)
            && (metadata_is_directory_link(&metadata) || metadata.file_type().is_symlink())
            && fs::metadata(path).is_ok_and(|target| target.is_dir()))
}

fn existing_directory_entry(path: &Path, metadata: &fs::Metadata) -> Result<()> {
    if metadata_is_directory_entry(metadata) {
        return Ok(());
    }

    if metadata_is_file_link(metadata) {
        return Err(CodexxError::Config(format!(
            "此链接被创建成了文件链接，不能作为文件夹使用：{}。请在创建链接的工具中重新建立目录链接",
            path.display()
        )));
    }

    if metadata_is_directory_link(metadata) || metadata.file_type().is_symlink() {
        return match fs::metadata(path) {
            Ok(target) if target.is_dir() => Ok(()),
            _ => Err(CodexxError::Config(format!(
                "文件夹链接已失效或目标不是文件夹：{}",
                path.display()
            ))),
        };
    }

    Err(CodexxError::Config(format!(
        "此路径已被同名文件占用，不是文件夹：{}",
        path.display()
    )))
}

pub(crate) fn ensure_directory(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => existing_directory_entry(path, &metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            match fs::create_dir_all(path) {
                Ok(()) => Ok(()),
                Err(create_error) => match fs::symlink_metadata(path) {
                    Ok(metadata) => existing_directory_entry(path, &metadata),
                    Err(_) => Err(io_err(path, create_error)),
                },
            }
        }
        Err(error) => Err(io_err(path, error)),
    }
}

pub(crate) fn read_to_string_if_exists(path: &Path) -> Result<String> {
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(path).map_err(|e| io_err(path, e))
}

#[cfg(test)]
pub(crate) fn harden_sensitive_file_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let metadata = match fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io_err(path, error)),
        };
        if !metadata.is_file() || metadata.permissions().mode() & 0o777 == 0o600 {
            return Ok(());
        }
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| io_err(path, error))?;
    }

    #[cfg(not(unix))]
    let _ = path;

    Ok(())
}

pub(crate) fn parse_toml_document(path: &Path, text: &str) -> Result<DocumentMut> {
    if text.trim().is_empty() {
        return Ok(DocumentMut::new());
    }
    text.parse::<DocumentMut>().map_err(|e| CodexxError::Toml {
        path: path.display().to_string(),
        message: e.to_string(),
    })
}

#[cfg(unix)]
fn atomic_write_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;

    let sensitive = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| matches!(name, "config.toml" | "auth.json"));
    if sensitive {
        return Some(0o600);
    }
    fs::metadata(path)
        .ok()
        .map(|metadata| metadata.permissions().mode() & 0o777)
}

fn create_atomic_temp(path: &Path, tmp: &Path, private: bool) -> Result<fs::File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);

    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

        let mode = private.then_some(0o600).or_else(|| atomic_write_mode(path));
        if let Some(mode) = mode {
            options.mode(mode);
            let file = options.open(tmp).map_err(|error| io_err(tmp, error))?;
            fs::set_permissions(tmp, fs::Permissions::from_mode(mode))
                .map_err(|error| io_err(tmp, error))?;
            return Ok(file);
        }
    }

    #[cfg(not(unix))]
    let _ = private;

    options.open(tmp).map_err(|error| io_err(tmp, error))
}

/// Resolve a final-component file symlink to the file it points at.
///
/// Directory symlinks are already written through, but a plain
/// temp-file-plus-rename over `config.toml`/`auth.json` would silently
/// replace a file symlink (the usual dotfiles/stow setup) with a regular
/// file, detaching the externally managed original. Writing to the link
/// target preserves the link; a broken link creates its target, matching
/// ordinary write-through behaviour.
pub(crate) fn resolve_file_link(path: &Path) -> Result<PathBuf> {
    const MAX_LINK_HOPS: usize = 40;
    let mut current = path.to_path_buf();
    // 0..=MAX so a chain of exactly MAX links still gets its terminal
    // path inspected instead of erroring one hop early.
    for hops in 0..=MAX_LINK_HOPS {
        let metadata = match fs::symlink_metadata(&current) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(current);
            }
            Err(error) => return Err(io_err(&current, error)),
        };
        if !metadata.file_type().is_symlink() {
            if metadata.is_dir() {
                return Err(CodexxError::Config(format!(
                    "文件路径指向文件夹，不能作为文件写入或删除：{}",
                    path.display()
                )));
            }
            return Ok(current);
        }
        if hops == MAX_LINK_HOPS {
            break;
        }
        let target = fs::read_link(&current).map_err(|e| io_err(&current, e))?;
        current = if target.is_absolute() {
            target
        } else {
            match current.parent() {
                Some(parent) => parent.join(target),
                None => target,
            }
        };
    }
    Err(CodexxError::Config(format!(
        "文件链接层级过深或存在循环：{}",
        path.display()
    )))
}

/// Abort if `path` no longer resolves to the destination an operation
/// already validated, so a concurrently retargeted link cannot make the
/// commit replace or delete a file that was never checked.
pub(crate) fn ensure_same_link_target(path: &Path, destination: &Path) -> Result<()> {
    if resolve_file_link(path)? == destination {
        return Ok(());
    }
    Err(CodexxError::Config(format!(
        "{} 的文件链接目标已被其他程序修改，本次写入已取消，请刷新后重试",
        path.display()
    )))
}

fn atomic_write_with_privacy_and_check<F>(
    path: &Path,
    bytes: &[u8],
    private: bool,
    pre_commit: F,
) -> Result<()>
where
    // The check receives the resolved destination that rename will
    // replace, so snapshot validation binds to that file, not the link.
    F: FnOnce(&Path) -> Result<()>,
{
    use std::sync::atomic::{AtomicU64, Ordering};
    static WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        ensure_directory(parent)?;
    }
    // Rename over the link target, never over the link itself. The temp
    // file lives beside the target so the rename stays on one filesystem;
    // `create_atomic_temp` still sees the original path so a linked
    // config.toml/auth.json keeps its owner-only mode.
    let destination = resolve_file_link(path)?;
    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() {
            ensure_directory(parent)?;
        }
    }
    let tmp = destination.with_extension(format!(
        "tmp.{}.{}.{}",
        std::process::id(),
        Local::now().timestamp_nanos_opt().unwrap_or_default(),
        WRITE_COUNTER.fetch_add(1, Ordering::Relaxed),
    ));
    let result = (|| {
        let mut file = create_atomic_temp(path, &tmp, private)?;
        file.write_all(bytes).map_err(|e| io_err(&tmp, e))?;
        file.sync_all().map_err(|e| io_err(&tmp, e))?;
        drop(file);
        pre_commit(&destination)?;
        ensure_same_link_target(path, &destination)?;
        fs::rename(&tmp, &destination).map_err(|e| io_err(path, e))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_write_with_privacy_and_check(path, bytes, false, |_| Ok(()))
}

pub(crate) fn atomic_write_checked<F>(path: &Path, bytes: &[u8], pre_commit: F) -> Result<()>
where
    F: FnOnce(&Path) -> Result<()>,
{
    atomic_write_with_privacy_and_check(path, bytes, false, pre_commit)
}

pub(crate) fn write_text(path: &Path, text: &str) -> Result<()> {
    atomic_write(path, text.as_bytes())
}

pub(crate) fn write_json(path: &Path, value: &Value) -> Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(|e| json_err(path, e))?;
    write_text(path, &(text + "\n"))
}

pub(crate) fn write_private_json(path: &Path, value: &Value) -> Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(|e| json_err(path, e))?;
    atomic_write_with_privacy_and_check(path, (text + "\n").as_bytes(), true, |_| Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_dir(name: &str) -> std::path::PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "codex-x-file-io-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed),
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create test directory");
        path
    }

    #[test]
    fn atomic_write_replaces_existing_file_without_temp_residue() {
        let dir = temp_dir("replace");
        let path = dir.join("state.json");
        fs::write(&path, b"old").expect("write original file");

        atomic_write(&path, b"new").expect("replace file atomically");

        assert_eq!(fs::read(&path).expect("read replaced file"), b"new");
        let entries = fs::read_dir(&dir)
            .expect("read test directory")
            .map(|entry| entry.expect("read directory entry").file_name())
            .collect::<Vec<_>>();
        assert_eq!(entries, vec![path.file_name().unwrap().to_os_string()]);

        fs::remove_dir_all(dir).expect("remove test directory");
    }

    #[test]
    fn checked_atomic_write_rejects_a_change_immediately_before_replace() {
        let dir = temp_dir("checked-race");
        let path = dir.join("config.toml");
        fs::write(&path, b"old").expect("write original file");

        let error = atomic_write_checked(&path, b"codex-x", |_| {
            fs::write(&path, b"external").expect("simulate external writer");
            Err(CodexxError::Config("stale snapshot".to_string()))
        })
        .expect_err("stale checked write must fail");

        assert!(error.to_string().contains("stale snapshot"));
        assert_eq!(fs::read(&path).expect("read external value"), b"external");
        assert_eq!(fs::read_dir(&dir).expect("read directory").count(), 1);
        fs::remove_dir_all(dir).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_restricts_sensitive_codex_files_and_preserves_other_modes() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("permissions");
        let config = dir.join("config.toml");
        let auth = dir.join("auth.json");
        let script = dir.join("tool.sh");
        for path in [&config, &auth, &script] {
            fs::write(path, b"old").expect("seed file");
        }
        fs::set_permissions(&config, fs::Permissions::from_mode(0o644)).expect("set config mode");
        fs::set_permissions(&auth, fs::Permissions::from_mode(0o644)).expect("set auth mode");
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("set script mode");

        atomic_write(&config, b"new config").expect("replace config");
        atomic_write(&auth, b"new auth").expect("replace auth");
        atomic_write(&script, b"new script").expect("replace script");

        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&config), 0o600);
        assert_eq!(mode(&auth), 0o600);
        assert_eq!(mode(&script), 0o755);
        fs::remove_dir_all(dir).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn harden_sensitive_permissions_updates_existing_files_without_creating_missing_files() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("harden-permissions");
        let config = dir.join("config.toml");
        let missing = dir.join("auth.json");
        fs::write(&config, b"model = \"gpt\"\n").expect("seed config");
        fs::set_permissions(&config, fs::Permissions::from_mode(0o644)).expect("set open mode");

        harden_sensitive_file_permissions(&config).expect("harden config");
        harden_sensitive_file_permissions(&missing).expect("ignore missing auth");

        assert_eq!(
            fs::metadata(&config).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(!missing.exists());
        fs::remove_dir_all(dir).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn private_json_is_private_from_its_first_atomic_write() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("private-json");
        let path = dir.join("official-snapshot.json");

        write_private_json(&path, &serde_json::json!({"token": "secret"}))
            .expect("write private JSON");

        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::remove_dir_all(dir).expect("remove test directory");
    }

    #[test]
    fn ensure_directory_accepts_existing_and_missing_directories() {
        let root = temp_dir("ensure-directory");
        let existing = root.join("existing");
        let missing = root.join("missing").join("nested");
        fs::create_dir(&existing).expect("create existing directory");

        ensure_directory(&existing).expect("accept existing directory");
        ensure_directory(&missing).expect("create missing directory");

        assert!(missing.is_dir());
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[test]
    fn ensure_directory_rejects_a_file_without_removing_it() {
        let root = temp_dir("ensure-directory-file");
        let occupied = root.join(".codex");
        fs::write(&occupied, "keep me").expect("create occupying file");

        let error = ensure_directory(&occupied).expect_err("file is not a directory");

        assert!(!directory_exists(&occupied));
        assert!(error.to_string().contains("不是文件夹"));
        assert_eq!(
            fs::read_to_string(&occupied).expect("read occupying file"),
            "keep me"
        );
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn ensure_directory_accepts_a_directory_symlink_and_rejects_a_broken_link() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("ensure-directory-link");
        let target = root.join("target");
        let link = root.join("linked-codex-home");
        let broken = root.join("broken-codex-home");
        fs::create_dir(&target).expect("create target directory");
        symlink(&target, &link).expect("create directory symlink");
        symlink(root.join("missing-target"), &broken).expect("create broken symlink");

        ensure_directory(&link).expect("accept directory symlink");
        atomic_write(&link.join("config.toml"), b"linked").expect("write through symlink");
        let error = ensure_directory(&broken).expect_err("reject broken symlink");

        assert_eq!(
            fs::read(target.join("config.toml")).expect("read symlink target"),
            b"linked"
        );
        assert!(error.to_string().contains("链接已失效"));
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn ensure_directory_accepts_a_windows_directory_symlink() {
        use std::os::windows::fs::symlink_dir;

        let root = temp_dir("ensure-directory-windows-link");
        let target = root.join("目标 文件夹");
        let link = root.join("linked-codex-home");
        fs::create_dir(&target).expect("create target directory");
        match symlink_dir(&target, &link) {
            Ok(()) => {}
            Err(error) if error.raw_os_error() == Some(1314) => {
                fs::remove_dir_all(root).expect("remove test directory");
                return;
            }
            Err(error) => panic!("create directory symlink: {error}"),
        }

        ensure_directory(&link).expect("accept Windows directory symlink");
        assert!(directory_exists(&link));
        atomic_write(&link.join("config.toml"), b"first").expect("first linked write");
        atomic_write(&link.join("config.toml"), b"second").expect("replace linked file");

        assert_eq!(
            fs::read(target.join("config.toml")).expect("read linked target"),
            b"second"
        );
        fs::remove_file(target.join("config.toml")).expect("remove target file");
        fs::remove_dir(&target).expect("remove symlink target");
        let error = ensure_directory(&link).expect_err("reject broken directory symlink");
        assert!(!directory_exists(&link));
        assert!(error.to_string().contains("链接已失效"));
        fs::remove_dir(&link).expect("remove directory symlink");
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_preserves_a_file_symlink_and_updates_its_target() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("atomic-write-file-symlink");
        let managed = root.join("dotfiles");
        fs::create_dir_all(&managed).expect("create managed directory");
        let target = managed.join("managed.toml");
        fs::write(&target, b"old").expect("write managed target");
        let link = root.join("config.toml");
        symlink(&target, &link).expect("create config symlink");

        atomic_write(&link, b"new config").expect("write through file symlink");

        assert!(
            fs::symlink_metadata(&link)
                .expect("link metadata")
                .file_type()
                .is_symlink(),
            "config.toml must remain a symlink"
        );
        assert_eq!(fs::read(&target).expect("read target"), b"new config");
        assert_eq!(fs::read(&link).expect("read through link"), b"new config");
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_creates_the_target_of_a_broken_file_symlink() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("atomic-write-broken-symlink");
        let target = root.join("managed.toml");
        let link = root.join("config.toml");
        symlink("managed.toml", &link).expect("create broken relative symlink");

        atomic_write(&link, b"created").expect("write through broken symlink");

        assert!(fs::symlink_metadata(&link)
            .expect("link metadata")
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&target).expect("read created target"), b"created");
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn ensure_directory_accepts_a_windows_junction() {
        use std::process::Command;

        let root = temp_dir("ensure-directory-windows-junction");
        let target = root.join("junction-target");
        let link = root.join("junction-codex-home");
        fs::create_dir(&target).expect("create junction target");
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .status()
            .expect("run mklink");
        assert!(status.success(), "create directory junction");

        ensure_directory(&link).expect("accept Windows junction");
        assert!(directory_exists(&link));
        atomic_write(&link.join("config.toml"), b"junction").expect("write through junction");

        assert_eq!(
            fs::read(target.join("config.toml")).expect("read junction target"),
            b"junction"
        );
        fs::remove_dir(&link).expect("remove directory junction");
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn ensure_directory_rejects_a_file_link_to_a_directory_without_removing_it() {
        use std::os::windows::fs::symlink_file;

        let root = temp_dir("ensure-directory-windows-file-link");
        let target = root.join("target");
        let link = root.join("linked-codex-home");
        fs::create_dir(&target).expect("create target directory");
        match symlink_file(&target, &link) {
            Ok(()) => {}
            Err(error) if error.raw_os_error() == Some(1314) => {
                fs::remove_dir_all(root).expect("remove test directory");
                return;
            }
            Err(error) => panic!("create file link: {error}"),
        }

        let error = ensure_directory(&link).expect_err("reject file link as directory");

        assert!(!directory_exists(&link));
        assert!(error.to_string().contains("文件链接"));
        assert!(fs::symlink_metadata(&link).is_ok());
        assert!(target.is_dir());
        fs::remove_file(&link).expect("remove file link");
        fs::remove_dir_all(root).expect("remove test directory");
    }

    #[cfg(unix)]
    #[test]
    fn resolve_file_link_accepts_exactly_forty_hops_and_rejects_forty_one() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("resolve-forty-hops");
        let target = root.join("target.toml");
        fs::write(&target, b"data").expect("write target");
        let mut next = target.clone();
        for index in (0..41).rev() {
            let link = root.join(format!("link-{index}"));
            symlink(&next, &link).expect("create chain link");
            next = link;
        }

        // link-1 heads a 40-link chain; link-0 heads 41 links.
        assert_eq!(
            resolve_file_link(&root.join("link-1")).expect("40 hops resolve"),
            target
        );
        assert!(resolve_file_link(&root.join("link-0")).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_rejects_a_symlink_to_a_directory_without_temp_residue() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("atomic-write-directory-link");
        let target = root.join("managed");
        fs::create_dir(&target).expect("create target directory");
        let link = root.join("config.toml");
        symlink(&target, &link).expect("create directory symlink");

        let error = atomic_write(&link, b"new").expect_err("directory target rejected");

        assert!(error.to_string().contains("文件夹"));
        assert!(target.is_dir());
        assert_eq!(fs::read_dir(&root).expect("read root").count(), 2);
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn checked_atomic_write_aborts_when_the_link_is_retargeted_before_commit() {
        use std::os::unix::fs::symlink;

        let root = temp_dir("checked-retarget");
        let first = root.join("first.toml");
        let second = root.join("second.toml");
        fs::write(&first, b"first").expect("write first target");
        fs::write(&second, b"second").expect("write second target");
        let link = root.join("config.toml");
        symlink(&first, &link).expect("create config symlink");

        let error = atomic_write_checked(&link, b"codex-x", |destination| {
            assert_eq!(destination, first.as_path());
            fs::remove_file(&link).expect("unlink before retarget");
            symlink(&second, &link).expect("retarget link");
            Ok(())
        })
        .expect_err("retargeted checked write must fail");

        assert!(error.to_string().contains("链接目标"));
        assert_eq!(fs::read(&first).expect("read first"), b"first");
        assert_eq!(fs::read(&second).expect("read second"), b"second");
        assert_eq!(fs::read_dir(&root).expect("read root").count(), 3);
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_keeps_a_linked_auth_json_owner_only() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let root = temp_dir("linked-auth-permissions");
        let target = root.join("credentials.data");
        fs::write(&target, b"old").expect("write credential target");
        fs::set_permissions(&target, fs::Permissions::from_mode(0o644)).expect("set open mode");
        let link = root.join("auth.json");
        symlink(&target, &link).expect("create auth symlink");

        atomic_write(&link, b"new").expect("write through auth symlink");

        // Sensitivity is judged by the logical auth.json name, not the
        // target's name, so the replaced target stays owner-only.
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(fs::symlink_metadata(&link)
            .expect("link metadata")
            .file_type()
            .is_symlink());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn atomic_write_preserves_a_windows_file_symlink() {
        use std::os::windows::fs::symlink_file;

        let root = temp_dir("atomic-write-windows-file-link");
        let target = root.join("managed.toml");
        fs::write(&target, b"old").expect("write target");
        let link = root.join("config.toml");
        match symlink_file(&target, &link) {
            Ok(()) => {}
            Err(error) if error.raw_os_error() == Some(1314) => {
                let _ = fs::remove_dir_all(root);
                return;
            }
            Err(error) => panic!("create file symlink: {error}"),
        }

        atomic_write(&link, b"new").expect("write through file symlink");

        assert!(fs::symlink_metadata(&link)
            .expect("link metadata")
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&target).expect("read target"), b"new");
        let _ = fs::remove_dir_all(root);
    }
}
