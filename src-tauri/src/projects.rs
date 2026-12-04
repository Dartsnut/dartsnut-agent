use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub folder_path: String,
    pub created_at: String,
    pub updated_at: String,
    pub last_opened_at: String,
    /// Decided once, the first time the folder is opened, and never recomputed:
    /// the sidebar's whole row interaction branches on it.
    #[serde(default)]
    pub kind: Option<String>,
    /// Whether the folder is still on disk. Derived per listing, never stored.
    #[serde(skip)]
    pub missing: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub archived_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoreFile {
    schema_version: u32,
    projects: Vec<ProjectRecord>,
    chats: Vec<ChatRecord>,
    #[serde(default)]
    last_opened_chat_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ProjectStore {
    root: PathBuf,
    file: PathBuf,
    data: StoreFile,
}

impl ProjectStore {
    pub fn open(user_data: impl AsRef<Path>) -> io::Result<Self> {
        let root = user_data.as_ref().join("projects");
        let file = root.join("projects.json");
        let data = match fs::read_to_string(&file) {
            Ok(body) => serde_json::from_str(&body).unwrap_or_else(|_| empty_store()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => empty_store(),
            Err(error) => return Err(error),
        };
        let mut store = Self { root, file, data };
        if backfill_kinds(&mut store.data.projects) {
            // Best effort: a kind that fails to persist is reclassified next open.
            let _ = store.save();
        }
        Ok(store)
    }

    pub fn list(&self) -> (Vec<ProjectRecord>, Vec<ChatRecord>) {
        let mut projects: Vec<ProjectRecord> = self
            .data
            .projects
            .iter()
            .map(|project| ProjectRecord {
                missing: !Path::new(&project.folder_path).is_dir(),
                ..project.clone()
            })
            .collect();
        projects.sort_by(|a, b| b.last_opened_at.cmp(&a.last_opened_at));
        let chats = self
            .data
            .chats
            .iter()
            .filter(|chat| chat.archived_at.is_none())
            .cloned()
            .collect();
        (projects, chats)
    }

    pub fn project(&self, project_id: &str) -> Option<ProjectRecord> {
        self.data
            .projects
            .iter()
            .find(|project| project.id == project_id)
            .cloned()
    }

    pub fn chat(&self, chat_id: &str) -> Option<ChatRecord> {
        self.data
            .chats
            .iter()
            .find(|chat| chat.id == chat_id)
            .cloned()
    }

    pub fn ensure_project(
        &mut self,
        folder_path: impl AsRef<Path>,
        name: Option<&str>,
    ) -> io::Result<ProjectRecord> {
        let folder = fs::canonicalize(folder_path.as_ref())
            .unwrap_or_else(|_| folder_path.as_ref().to_path_buf());
        if let Some(project) = self
            .data
            .projects
            .iter()
            .find(|project| Path::new(&project.folder_path) == folder)
        {
            return Ok(project.clone());
        }
        let stamp = now();
        let project = ProjectRecord {
            id: Uuid::new_v4().to_string(),
            name: name
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| {
                    folder
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or("Project")
                })
                .to_owned(),
            folder_path: folder.to_string_lossy().into_owned(),
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
            last_opened_at: stamp,
            kind: Some(classify_folder(&folder).to_owned()),
            missing: false,
        };
        self.data.projects.push(project.clone());
        self.save()?;
        Ok(project)
    }

    pub fn create_chat(&mut self, project_id: &str, title: Option<&str>) -> io::Result<ChatRecord> {
        if !self
            .data
            .projects
            .iter()
            .any(|project| project.id == project_id)
        {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "project does not exist",
            ));
        }
        let stamp = now();
        let chat = ChatRecord {
            id: Uuid::new_v4().to_string(),
            project_id: project_id.to_owned(),
            title: title
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("New chat")
                .to_owned(),
            created_at: stamp.clone(),
            updated_at: stamp,
            archived_at: None,
        };
        self.data.chats.push(chat.clone());
        self.save()?;
        Ok(chat)
    }

    pub fn remove_project(&mut self, project_id: &str) -> io::Result<bool> {
        let existed = self
            .data
            .projects
            .iter()
            .any(|project| project.id == project_id);
        if !existed {
            return Ok(false);
        }
        self.data
            .projects
            .retain(|project| project.id != project_id);
        self.data.chats.retain(|chat| chat.project_id != project_id);
        if self
            .data
            .last_opened_chat_id
            .as_deref()
            .is_some_and(|_chat| {
                !self
                    .data
                    .chats
                    .iter()
                    .any(|item| Some(item.id.as_str()) == self.data.last_opened_chat_id.as_deref())
            })
        {
            self.data.last_opened_chat_id = None;
        }
        self.save()?;
        Ok(true)
    }

    pub fn archive_chat(&mut self, chat_id: &str) -> io::Result<bool> {
        let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) else {
            return Ok(false);
        };
        if chat.archived_at.is_none() {
            chat.archived_at = Some(now());
            chat.updated_at = now();
        }
        if self.data.last_opened_chat_id.as_deref() == Some(chat_id) {
            self.data.last_opened_chat_id = None;
        }
        self.save()?;
        Ok(true)
    }

    pub fn rename_chat(&mut self, chat_id: &str, title: &str) -> io::Result<bool> {
        let title = title.trim();
        if title.is_empty() {
            return Ok(false);
        }
        let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) else {
            return Ok(false);
        };
        chat.title = title.chars().take(120).collect();
        chat.updated_at = now();
        self.save()?;
        Ok(true)
    }

    fn save(&self) -> io::Result<()> {
        let body = serde_json::to_string_pretty(&self.data).map_err(io::Error::other)? + "\n";
        fs::create_dir_all(&self.root)?;
        let tmp = self.file.with_extension(format!("{}.tmp", Uuid::new_v4()));
        fs::write(&tmp, body)?;
        fs::rename(tmp, &self.file)
    }
}

fn empty_store() -> StoreFile {
    StoreFile {
        schema_version: 1,
        projects: Vec::new(),
        chats: Vec::new(),
        last_opened_chat_id: None,
    }
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// A workspace is Scratch when its root offers an `.sb3` at all, and Python
/// otherwise. `scan_workspace`'s finer verdicts are open-time refusals, not
/// kinds: a folder can be a Scratch workspace the device would still reject.
fn classify_folder(folder: &Path) -> &'static str {
    if crate::scratch::offers_scratch(folder) {
        "scratch"
    } else {
        "python"
    }
}

/// Classifies projects stored before kinds were recorded. A folder that is not
/// there is left unclassified rather than guessed, and retried next open, so a
/// project on an unmounted volume is not frozen into the wrong kind.
fn backfill_kinds(projects: &mut [ProjectRecord]) -> bool {
    let mut changed = false;
    for project in projects.iter_mut().filter(|project| project.kind.is_none()) {
        let folder = Path::new(&project.folder_path);
        if folder.is_dir() {
            project.kind = Some(classify_folder(folder).to_owned());
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_and_reloads_project_store_atomically() {
        let root = std::env::temp_dir().join(format!("dartsnut-projects-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let mut store = ProjectStore::open(&root).unwrap();
        let created = store.ensure_project(&workspace, Some("Demo")).unwrap();
        let reloaded = ProjectStore::open(&root).unwrap();
        let (projects, chats) = reloaded.list();
        assert_eq!(projects, vec![created]);
        assert!(chats.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn renames_chat_and_persists_title() {
        let root = std::env::temp_dir().join(format!("dartsnut-projects-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        let mut store = ProjectStore::open(&root).unwrap();
        let project = store.ensure_project(&workspace, None).unwrap();
        let chat = store.create_chat(&project.id, None).unwrap();
        assert!(store.rename_chat(&chat.id, "  Build widget  ").unwrap());
        let (_, chats) = ProjectStore::open(&root).unwrap().list();
        assert_eq!(chats[0].title, "Build widget");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn records_kind_once_and_reports_missing_folders() {
        let root = std::env::temp_dir().join(format!("dartsnut-projects-{}", Uuid::new_v4()));
        let scratch = root.join("scratch-ws");
        let python = root.join("python-ws");
        fs::create_dir_all(&scratch).unwrap();
        fs::create_dir_all(&python).unwrap();
        fs::write(scratch.join("game.sb3"), b"not a zip").unwrap();
        let mut store = ProjectStore::open(&root).unwrap();
        let scratch_project = store.ensure_project(&scratch, None).unwrap();
        store.ensure_project(&python, None).unwrap();
        assert_eq!(scratch_project.kind.as_deref(), Some("scratch"));
        assert_eq!(
            store.project(&scratch_project.id).unwrap().kind.as_deref(),
            Some("scratch")
        );

        // Removing the .sb3 does not reclassify: the kind is decided once.
        fs::remove_file(scratch.join("game.sb3")).unwrap();
        fs::remove_dir_all(&python).unwrap();
        let (projects, _) = ProjectStore::open(&root).unwrap().list();
        let by_name = |name: &str| projects.iter().find(|p| p.name == name).unwrap();
        assert_eq!(by_name("scratch-ws").kind.as_deref(), Some("scratch"));
        assert!(!by_name("scratch-ws").missing);
        assert!(by_name("python-ws").missing);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn classifies_projects_stored_before_kinds_existed() {
        let root = std::env::temp_dir().join(format!("dartsnut-projects-{}", Uuid::new_v4()));
        let workspace = root.join("workspace");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(workspace.join("game.sb3"), b"not a zip").unwrap();
        fs::create_dir_all(root.join("projects")).unwrap();
        fs::write(
            root.join("projects/projects.json"),
            format!(
                r#"{{"schema_version":1,"projects":[{{"id":"p1","name":"Old","folderPath":{},"createdAt":"t","updatedAt":"t","lastOpenedAt":"t"}}],"chats":[]}}"#,
                serde_json::to_string(&workspace.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        let (projects, _) = ProjectStore::open(&root).unwrap().list();
        assert_eq!(projects[0].kind.as_deref(), Some("scratch"));
        // Persisted, so the next open does not rescan.
        let stored = fs::read_to_string(root.join("projects/projects.json")).unwrap();
        assert!(stored.contains("\"kind\": \"scratch\""));
        fs::remove_dir_all(root).unwrap();
    }
}
