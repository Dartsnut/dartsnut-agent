use flate2::{write::GzEncoder, Compression};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use tar::{Builder, Header};

const DEFAULT_EXCLUSIONS: &[&str] = &[".git", ".venv", "node_modules", "target", "assets/.tmp"];

/// Build deterministic gzip-compressed USTAR archive from workspace contents.
/// Entries use stable ordering and metadata; symlinks are rejected to prevent
/// archive traversal and remote deployment outside the workspace root.
pub fn create_workspace_archive(root: impl AsRef<Path>) -> io::Result<Vec<u8>> {
    create_archive(root.as_ref(), "")
}

// The Community uploader strips the first path component before repacking.
const COMMUNITY_PREFIX: &str = "payload/";

pub fn create_community_workspace_archive(root: &Path) -> io::Result<Vec<u8>> {
    create_archive(root, COMMUNITY_PREFIX)
}

pub fn create_scratch_community_archive(root: &Path, name: &std::ffi::OsStr, release_conf: &[u8]) -> io::Result<Vec<u8>> {
    let guard = crate::workspace::WorkspaceRoot::open(root).map_err(io::Error::other)?;
    let relative = Path::new(name);
    let path = guard.resolve(relative).map_err(io::Error::other)?;
    if path != guard.path().join(relative) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "The Scratch project must not be a symbolic link."));
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let project = options.open(path)?;
    let metadata = project.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The Scratch project must be a regular workspace file.",
        ));
    }
    let mut builder = Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    append_file(
        &mut builder,
        format!("{COMMUNITY_PREFIX}project.sb3"),
        metadata.len(),
        project,
    )?;
    append_file(
        &mut builder,
        format!("{COMMUNITY_PREFIX}conf.json"),
        release_conf.len() as u64,
        release_conf,
    )?;
    builder.into_inner()?.finish()
}

fn create_archive(root: &Path, prefix: &str) -> io::Result<Vec<u8>> {
    let root = fs::canonicalize(root)?;
    let mut builder = Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    let mut entries = Vec::new();
    collect_entries(&root, &root, &mut entries, !prefix.is_empty())?;
    entries.sort();
    for relative in entries {
        let source = root.join(&relative);
        let metadata = fs::symlink_metadata(&source)?;
        if metadata.file_type().is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("symlink is not allowed in archive: {}", relative.display()),
            ));
        }
        let name = relative.to_string_lossy().replace('\\', "/");
        let name = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}{name}")
        };
        if metadata.is_dir() {
            let mut header = archive_header(tar::EntryType::Directory, 0o755, 0);
            builder.append_data(&mut header, format!("{name}/"), io::empty())?;
        } else if metadata.is_file() {
            append_file(&mut builder, name, metadata.len(), fs::File::open(&source)?)?;
        }
    }
    builder.into_inner()?.finish()
}

fn archive_header(kind: tar::EntryType, mode: u32, size: u64) -> Header {
    let mut header = Header::new_ustar();
    header.set_entry_type(kind);
    header.set_mode(mode);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_size(size);
    header.set_cksum();
    header
}

fn append_file(
    builder: &mut Builder<GzEncoder<Vec<u8>>>,
    name: String,
    size: u64,
    contents: impl io::Read,
) -> io::Result<()> {
    let mut header = archive_header(tar::EntryType::Regular, 0o644, size);
    builder.append_data(&mut header, name, contents)
}

fn collect_entries(
    root: &Path,
    current: &Path,
    output: &mut Vec<PathBuf>,
    community_upload: bool,
) -> io::Result<()> {
    let mut children = fs::read_dir(current)?.collect::<Result<Vec<_>, io::Error>>()?;
    children.sort_by_key(|entry| entry.file_name());
    for child in children {
        let path = child.path();
        let relative = path
            .strip_prefix(root)
            .map_err(io::Error::other)?
            .to_path_buf();
        validate_relative(&relative)?;
        if is_excluded(&relative) || (community_upload && relative.starts_with(".dartsnut")) {
            continue;
        }
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("symlink is not allowed in archive: {}", relative.display()),
            ));
        }
        output.push(relative);
        if metadata.is_dir() {
            collect_entries(root, &path, output, community_upload)?;
        }
    }
    Ok(())
}

fn is_excluded(relative: &Path) -> bool {
    let normalized = relative.to_string_lossy().replace('\\', "/");
    DEFAULT_EXCLUSIONS
        .iter()
        .any(|excluded| normalized == *excluded || normalized.starts_with(&format!("{excluded}/")))
}

fn validate_relative(path: &Path) -> io::Result<()> {
    if path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir | Component::RootDir))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("path escapes workspace: {}", path.display()),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use uuid::Uuid;

    #[test]
    fn archive_is_sorted_deterministic_and_excludes_runtime_dirs() {
        let root = std::env::temp_dir().join(format!("dartsnut-archive-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("z.txt"), b"z").unwrap();
        fs::write(root.join("src/a.txt"), b"a").unwrap();
        fs::write(root.join("node_modules/ignored"), b"x").unwrap();
        let first = create_workspace_archive(&root).unwrap();
        let second = create_workspace_archive(&root).unwrap();
        assert_eq!(first, second);
        let decoder = flate2::read::GzDecoder::new(Cursor::new(first));
        let mut archive = tar::Archive::new(decoder);
        let names = archive
            .entries()
            .unwrap()
            .map(|entry| {
                entry
                    .unwrap()
                    .path()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect::<Vec<_>>();
        assert_eq!(names, vec!["src/", "src/a.txt", "z.txt"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn community_upload_keeps_python_paths_after_root_stripping() {
        let root = std::env::temp_dir().join(format!("dartsnut-community-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::create_dir_all(root.join(".dartsnut")).unwrap();
        fs::write(root.join("pyproject.toml"), b"[project]\nname = 'demo'\n").unwrap();
        fs::write(root.join("assets/logo.png"), b"logo").unwrap();
        fs::write(root.join(".dartsnut/local.json"), b"private").unwrap();

        let upload = create_community_workspace_archive(&root).unwrap();
        let decoder = flate2::read::GzDecoder::new(upload.as_slice());
        let names = tar::Archive::new(decoder)
            .entries()
            .unwrap()
            .map(|entry| entry.unwrap().path().unwrap().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            ["payload/assets/", "payload/assets/logo.png", "payload/pyproject.toml"]
                .map(PathBuf::from)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("dartsnut-archive-link-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        symlink("/tmp", root.join("escape")).unwrap();
        let error = create_workspace_archive(&root).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        fs::remove_dir_all(root).unwrap();
    }
}
