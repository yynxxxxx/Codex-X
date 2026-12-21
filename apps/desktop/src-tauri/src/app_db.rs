use crate::error::{CodexxError, Result};
use crate::file_io::ensure_directory;
use crate::paths::app_home;
use crate::sqlite_utils::table_column_set;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const APP_DB_SCHEMA_VERSION: i64 = 11;

struct DatabaseInitializer {
    migration_lock: Mutex<()>,
}

impl DatabaseInitializer {
    fn new() -> Self {
        Self {
            migration_lock: Mutex::new(()),
        }
    }

    fn open_at(&self, path: &Path) -> Result<Connection> {
        self.open_at_with(path, initialize_schema)
    }

    fn open_at_with(
        &self,
        path: &Path,
        initialize: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<Connection> {
        if let Some(parent) = path.parent() {
            ensure_directory(parent)?;
        }
        let conn = Connection::open(path).map_err(|e| CodexxError::Database(e.to_string()))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| CodexxError::Database(e.to_string()))?;
        restrict_db_permissions(path);

        if schema_is_current(&conn)? {
            let mode: String = conn
                .pragma_query_value(None, "journal_mode", |row| row.get(0))
                .unwrap_or_default();
            if mode.eq_ignore_ascii_case("wal") {
                let _ = conn.pragma_update(None, "synchronous", "NORMAL");
            }
            return Ok(conn);
        }

        // Serialize first-time migrations inside this process. The persistent
        // schema version also prevents repeated migrations across launches and
        // detects a database replaced at the same path.
        let _migration_guard = self
            .migration_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !schema_is_current(&conn)? {
            migrate_schema(&conn, initialize)?;
        }
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        let _ = conn.pragma_update(None, "synchronous", "NORMAL");
        restrict_db_permissions(path);
        Ok(conn)
    }
}

fn schema_version(conn: &Connection) -> Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| CodexxError::Database(error.to_string()))
}

fn schema_is_current(conn: &Connection) -> Result<bool> {
    Ok(schema_version(conn)? >= APP_DB_SCHEMA_VERSION)
}

fn migrate_schema(
    conn: &Connection,
    initialize: impl FnOnce(&Connection) -> Result<()>,
) -> Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|error| CodexxError::Database(error.to_string()))?;

    let migration = (|| {
        // Another Codex-X process may have completed the migration while this
        // connection waited for SQLite's write lock.
        if !schema_is_current(conn)? {
            initialize(conn)?;
            conn.pragma_update(None, "user_version", APP_DB_SCHEMA_VERSION)
                .map_err(|error| CodexxError::Database(error.to_string()))?;
        }
        conn.execute_batch("COMMIT")
            .map_err(|error| CodexxError::Database(error.to_string()))
    })();

    match migration {
        Ok(()) => Ok(()),
        Err(error) => match conn.execute_batch("ROLLBACK") {
            Ok(()) => Err(error),
            Err(rollback_error) => Err(CodexxError::Database(format!(
                "{error}; app database migration rollback failed: {rollback_error}"
            ))),
        },
    }
}

fn database_initializer() -> &'static DatabaseInitializer {
    static INITIALIZER: OnceLock<DatabaseInitializer> = OnceLock::new();
    INITIALIZER.get_or_init(DatabaseInitializer::new)
}

#[cfg(unix)]
fn restrict_db_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    for candidate in [
        path.to_path_buf(),
        PathBuf::from(format!("{}-wal", path.display())),
        PathBuf::from(format!("{}-shm", path.display())),
    ] {
        if candidate.exists() {
            let _ = std::fs::set_permissions(&candidate, std::fs::Permissions::from_mode(0o600));
        }
    }
}

#[cfg(not(unix))]
fn restrict_db_permissions(_path: &Path) {}

#[cfg(test)]
pub(crate) fn test_db_guard() -> std::sync::MutexGuard<'static, ()> {
    use std::sync::{Mutex, OnceLock};
    static TEST_DB_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    TEST_DB_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn db_path() -> Result<PathBuf> {
    Ok(app_home()?.join("codexx.db"))
}

fn ensure_sqlite_column(
    conn: &Connection,
    table: &str,
    column: &str,
    alter_sql: &str,
) -> Result<()> {
    let cols = table_column_set(conn, table)?;
    if cols.contains(column) {
        return Ok(());
    }
    match conn.execute(alter_sql, []) {
        Ok(_) => Ok(()),
        Err(e) => {
            let message = e.to_string().to_ascii_lowercase();
            if message.contains("duplicate column") || message.contains("duplicate column name") {
                // Another running Codex-X process may have applied the same
                // lightweight migration between our PRAGMA check and ALTER.
                Ok(())
            } else {
                Err(CodexxError::Database(e.to_string()))
            }
        }
    }
}

fn initialize_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS providers (
            id TEXT PRIMARY KEY,
            provider_name TEXT NOT NULL,
            base_url TEXT NOT NULL,
            model TEXT NOT NULL,
            api_key TEXT,
            toml_config TEXT,
            wire_api TEXT NOT NULL DEFAULT 'responses',
            requires_openai_auth INTEGER NOT NULL DEFAULT 1,
            model_mappings_json TEXT NOT NULL DEFAULT '[]',
            upstream_api TEXT,
            source TEXT NOT NULL DEFAULT 'manual',
            source_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_providers_updated_at ON providers(updated_at DESC);
        CREATE TABLE IF NOT EXISTS prompts (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            filename TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_prompts_updated_at ON prompts(updated_at DESC);
        CREATE TABLE IF NOT EXISTS builtin_prompt_cache (
            id TEXT PRIMARY KEY,
            filename TEXT NOT NULL,
            source_url TEXT NOT NULL,
            content TEXT NOT NULL,
            checked_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS builtin_prompt_overrides (
            template_id TEXT PRIMARY KEY,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS managed_mcp_servers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            server_config TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS managed_skills (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            directory TEXT NOT NULL,
            source_path TEXT,
            content_hash TEXT,
            enabled INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS skills_mcp_notes (
            codex_dir TEXT NOT NULL,
            item_kind TEXT NOT NULL CHECK(item_kind IN ('skill', 'mcp')),
            item_id TEXT NOT NULL,
            note TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(codex_dir, item_kind, item_id)
        );
        CREATE TABLE IF NOT EXISTS active_provider_selections (
            codex_dir TEXT PRIMARY KEY,
            provider_id TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_failover (
            codex_dir TEXT PRIMARY KEY,
            record_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_common_config_state (
            codex_dir TEXT PRIMARY KEY,
            handled_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS official_profiles (
            codex_dir TEXT NOT NULL,
            id TEXT NOT NULL,
            provider_name TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(codex_dir, id)
        );
        CREATE TABLE IF NOT EXISTS official_profile_selections (
            codex_dir TEXT PRIMARY KEY,
            profile_id TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS official_profile_defaults (
            codex_dir TEXT PRIMARY KEY,
            profile_id TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_card_orders (
            codex_dir TEXT PRIMARY KEY,
            order_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_proxy_overrides (
            provider_id TEXT PRIMARY KEY,
            mode TEXT NOT NULL CHECK(mode IN ('inherit', 'direct', 'custom')),
            proxy_url TEXT,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_workspaces (
            path TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    ensure_sqlite_column(
        conn,
        "providers",
        "toml_config",
        "ALTER TABLE providers ADD COLUMN toml_config TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "providers",
        "source",
        "ALTER TABLE providers ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'",
    )?;
    ensure_sqlite_column(
        conn,
        "providers",
        "source_id",
        "ALTER TABLE providers ADD COLUMN source_id TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "providers",
        "model_mappings_json",
        "ALTER TABLE providers ADD COLUMN model_mappings_json TEXT NOT NULL DEFAULT '[]'",
    )?;
    ensure_sqlite_column(
        conn,
        "providers",
        "upstream_api",
        "ALTER TABLE providers ADD COLUMN upstream_api TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "managed_skills",
        "repo_owner",
        "ALTER TABLE managed_skills ADD COLUMN repo_owner TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "managed_skills",
        "repo_name",
        "ALTER TABLE managed_skills ADD COLUMN repo_name TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "managed_skills",
        "repo_branch",
        "ALTER TABLE managed_skills ADD COLUMN repo_branch TEXT",
    )?;
    ensure_sqlite_column(
        conn,
        "managed_skills",
        "subpath",
        "ALTER TABLE managed_skills ADD COLUMN subpath TEXT",
    )?;
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_providers_source_identity
         ON providers(source, source_id)
         WHERE source_id IS NOT NULL;",
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    conn.execute(
        "DELETE FROM prompts
         WHERE id LIKE 'external-%'
           AND EXISTS (
             SELECT 1 FROM prompts AS kept
             WHERE lower(kept.filename) = lower(prompts.filename)
               AND kept.id NOT LIKE 'external-%'
           )",
        [],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    conn.execute(
        "DELETE FROM prompts
         WHERE id LIKE 'external-%'
           AND EXISTS (
             SELECT 1 FROM prompts AS kept
             WHERE kept.content = prompts.content
               AND kept.id NOT LIKE 'external-%'
           )",
        [],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    conn.execute(
        "DELETE FROM prompts
         WHERE id LIKE 'external-%'
           AND EXISTS (
             SELECT 1 FROM prompts AS kept
             WHERE kept.content = prompts.content
               AND kept.id LIKE 'external-%'
               AND kept.rowid <> prompts.rowid
               AND (kept.updated_at > prompts.updated_at OR (kept.updated_at = prompts.updated_at AND kept.rowid > prompts.rowid))
           )",
        [],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    Ok(())
}

pub(crate) fn open() -> Result<Connection> {
    database_initializer().open_at(&db_path()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Barrier};
    use std::thread;
    use std::time::Duration;

    fn test_db_path(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let suffix = COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir()
            .join(format!(
                "codex-x-app-db-{name}-{}-{suffix}",
                std::process::id()
            ))
            .join("codexx.db")
    }

    fn remove_test_db(path: &Path) {
        if let Some(parent) = path.parent() {
            fs::remove_dir_all(parent).expect("remove app database test directory");
        }
    }

    #[test]
    fn repeated_opens_do_not_rerun_legacy_cleanup() {
        let path = test_db_path("cleanup-once");
        let initializer = DatabaseInitializer::new();
        let conn = initializer.open_at(&path).expect("initialize database");
        conn.execute_batch(
            "INSERT INTO prompts (id, title, filename, content, created_at, updated_at)
             VALUES
               ('kept', 'Kept', 'same.md', 'same', '1', '1'),
               ('external-duplicate', 'Duplicate', 'same.md', 'same', '2', '2');",
        )
        .expect("seed a post-migration duplicate");
        drop(conn);

        let reopened_initializer = DatabaseInitializer::new();
        let conn = reopened_initializer
            .open_at(&path)
            .expect("reopen database in a new process lifecycle");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM prompts", [], |row| row.get(0))
            .expect("count prompts after reopen");
        assert_eq!(count, 2, "reopen must not rerun migration cleanup");
        drop(conn);
        remove_test_db(&path);
    }

    #[test]
    fn database_replaced_at_the_same_path_is_initialized_again() {
        let path = test_db_path("replace-database");
        let initializer = DatabaseInitializer::new();
        let conn = initializer.open_at(&path).expect("initialize database");
        assert_eq!(
            schema_version(&conn).expect("read schema version"),
            APP_DB_SCHEMA_VERSION
        );
        drop(conn);

        fs::remove_file(&path).expect("replace initialized database");
        let conn = initializer
            .open_at(&path)
            .expect("initialize replacement database");
        let provider_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM providers", [], |row| row.get(0))
            .expect("query replacement database schema");
        assert_eq!(provider_count, 0);
        assert_eq!(
            schema_version(&conn).expect("read replacement version"),
            APP_DB_SCHEMA_VERSION
        );
        drop(conn);
        remove_test_db(&path);
    }

    #[test]
    fn version_four_provider_rows_migrate_with_empty_model_mappings() {
        let path = test_db_path("provider-model-mappings-v5");
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch("CREATE TABLE providers (
            id TEXT PRIMARY KEY, provider_name TEXT NOT NULL, base_url TEXT NOT NULL,
            model TEXT NOT NULL, api_key TEXT, toml_config TEXT,
            wire_api TEXT NOT NULL DEFAULT 'responses', requires_openai_auth INTEGER NOT NULL DEFAULT 1,
            source TEXT NOT NULL DEFAULT 'manual', source_id TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            INSERT INTO providers (id, provider_name, base_url, model, api_key, source, source_id, created_at, updated_at)
            VALUES ('legacy-models', 'Existing provider', 'https://migration.example.test/v1', 'existing-model', 'fixture-key', 'cc-switch', 'source-row', 'original-created', 'original-updated');
            PRAGMA user_version = 4;").unwrap();
        drop(legacy);
        let migrated = DatabaseInitializer::new().open_at(&path).unwrap();
        assert_eq!(schema_version(&migrated).unwrap(), APP_DB_SCHEMA_VERSION);
        assert_eq!(
            migrated
                .query_row(
                    "SELECT COUNT(*) FROM provider_common_config_state",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        let stored = crate::providers::list_saved_providers_on_connection(&migrated).unwrap();
        assert_eq!(stored.len(), 1);
        assert!(stored[0].model_mappings.is_empty());
        assert_eq!(stored[0].model, "existing-model");
        assert_eq!(stored[0].api_key.as_deref(), Some("fixture-key"));
        let metadata: (String, String, String, String, String) = migrated.query_row(
            "SELECT source, source_id, created_at, updated_at, model_mappings_json FROM providers WHERE id = 'legacy-models'", [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        ).unwrap();
        assert_eq!(
            metadata,
            (
                "cc-switch".into(),
                "source-row".into(),
                "original-created".into(),
                "original-updated".into(),
                "[]".into()
            )
        );
        drop(migrated);
        remove_test_db(&path);
    }

    #[test]
    fn version_seven_database_adds_card_order_preferences_without_changing_provider_data() {
        let path = test_db_path("provider-card-order-v8");
        let initializer = DatabaseInitializer::new();
        let legacy = initializer.open_at(&path).unwrap();
        legacy.execute_batch(
            "INSERT INTO providers
               (id, provider_name, base_url, model, api_key, created_at, updated_at)
             VALUES ('existing', 'Existing provider', 'https://fixture.test/v1', 'fixture-model',
               'fixture-key', 'original-created', 'original-updated');
             INSERT INTO official_profiles
               (codex_dir, id, provider_name, created_at, updated_at)
             VALUES ('/fixture/config', 'existing-account', 'Existing account', 'created', 'updated');
             DROP TABLE provider_card_orders;
             PRAGMA user_version = 7;",
        )
        .unwrap();
        let before = crate::providers::list_saved_providers_on_connection(&legacy).unwrap();
        drop(legacy);

        let migrated = initializer.open_at(&path).unwrap();
        assert_eq!(schema_version(&migrated).unwrap(), APP_DB_SCHEMA_VERSION);
        assert_eq!(
            crate::providers::list_saved_providers_on_connection(&migrated).unwrap(),
            before
        );
        let timestamps: (String, String) = migrated
            .query_row(
                "SELECT created_at, updated_at FROM providers WHERE id = 'existing'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            timestamps,
            ("original-created".into(), "original-updated".into())
        );
        assert_eq!(
            migrated
                .query_row(
                    "SELECT provider_name FROM official_profiles WHERE id = 'existing-account'",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "Existing account"
        );
        assert_eq!(
            migrated
                .query_row("SELECT COUNT(*) FROM provider_card_orders", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            0
        );
        drop(migrated);
        remove_test_db(&path);
    }

    #[test]
    fn version_eight_migration_keeps_provider_data_and_defaults_upstream_api_to_null() {
        let path = test_db_path("provider-upstream-api-v9");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let legacy = Connection::open(&path).unwrap();
        legacy
            .execute_batch(
                "CREATE TABLE providers (
                id TEXT PRIMARY KEY,
                provider_name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                model TEXT NOT NULL,
                api_key TEXT,
                toml_config TEXT,
                wire_api TEXT NOT NULL DEFAULT 'responses',
                requires_openai_auth INTEGER NOT NULL DEFAULT 1,
                model_mappings_json TEXT NOT NULL DEFAULT '[]',
                source TEXT NOT NULL DEFAULT 'manual',
                source_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            INSERT INTO providers
                (id, provider_name, base_url, model, api_key, toml_config, wire_api,
                 requires_openai_auth, model_mappings_json, source, source_id,
                 created_at, updated_at)
            VALUES
                ('legacy-responses', 'Existing Responses provider', 'https://responses.fixture/v1',
                 'existing-model', 'fixture-secret', 'model_provider = \"custom\"', 'responses',
                 1, '[{\"displayName\":\"Mapped model\",\"model\":\"upstream-model\"}]',
                 'cc-switch', 'fixture-source-row', 'original-created', 'original-updated'),
                ('legacy-chat', 'Existing Chat provider', 'https://chat.fixture/v1',
                 'chat-model', NULL, NULL, 'chat',
                 0, '[]', 'manual', NULL, 'chat-created', 'chat-updated');
            PRAGMA user_version = 8;",
            )
            .unwrap();
        assert_eq!(schema_version(&legacy).unwrap(), 8);
        assert!(!table_column_set(&legacy, "providers")
            .unwrap()
            .contains("upstream_api"));
        let snapshot = |conn: &Connection| {
            let mut statement = conn
                .prepare(
                    "SELECT id, provider_name, base_url, model, api_key, toml_config,
                        wire_api, requires_openai_auth, model_mappings_json,
                        source, source_id, created_at, updated_at
                 FROM providers ORDER BY id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    (0..13)
                        .map(|index| row.get::<_, rusqlite::types::Value>(index))
                        .collect::<rusqlite::Result<Vec<_>>>()
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let before = snapshot(&legacy);
        drop(legacy);

        let initializer = DatabaseInitializer::new();
        let migrated = initializer.open_at(&path).unwrap();
        assert_eq!(schema_version(&migrated).unwrap(), APP_DB_SCHEMA_VERSION);
        assert!(table_column_set(&migrated, "providers")
            .unwrap()
            .contains("upstream_api"));
        assert_eq!(
            snapshot(&migrated),
            before,
            "all pre-existing provider columns must survive migration unchanged"
        );
        let upstream_values = migrated
            .prepare("SELECT upstream_api FROM providers ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get::<_, Option<String>>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(upstream_values, vec![None, None]);
        let providers = crate::providers::list_saved_providers_on_connection(&migrated).unwrap();
        assert_eq!(providers.len(), 2);
        let responses = providers
            .iter()
            .find(|provider| provider.id == "legacy-responses")
            .unwrap();
        assert!(responses.upstream_api.is_none());
        assert_eq!(responses.api_key.as_deref(), Some("fixture-secret"));
        assert_eq!(responses.model_mappings.len(), 1);
        assert_eq!(responses.model_mappings[0].model, "upstream-model");
        drop(migrated);

        let reopened = DatabaseInitializer::new().open_at(&path).unwrap();
        assert_eq!(schema_version(&reopened).unwrap(), APP_DB_SCHEMA_VERSION);
        assert_eq!(
            snapshot(&reopened),
            before,
            "reopening must leave migrated provider data unchanged"
        );
        assert_eq!(
            reopened
                .query_row(
                    "SELECT COUNT(*) FROM providers WHERE upstream_api IS NULL",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
        drop(reopened);
        remove_test_db(&path);
    }

    #[test]
    fn version_one_database_migrates_new_metadata_tables_without_data_loss() {
        let path = test_db_path("skills-mcp-notes-migration");
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create legacy database directory");
        }
        let legacy = Connection::open(&path).expect("create legacy database");
        legacy
            .execute_batch(
                "CREATE TABLE managed_skills (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT,
                    directory TEXT NOT NULL,
                    source_path TEXT,
                    content_hash TEXT,
                    enabled INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO managed_skills
                    (id, name, directory, enabled, updated_at)
                VALUES ('legacy-skill', 'Legacy skill', 'legacy-skill', 1, '2026-01-01T00:00:00Z');
                PRAGMA user_version = 1;",
            )
            .expect("seed version one database");
        drop(legacy);

        let initializer = DatabaseInitializer::new();
        let migrated = initializer.open_at(&path).expect("migrate database");
        assert_eq!(
            schema_version(&migrated).expect("read migrated schema version"),
            APP_DB_SCHEMA_VERSION
        );
        let skill_count: i64 = migrated
            .query_row(
                "SELECT COUNT(*) FROM managed_skills WHERE id = 'legacy-skill'",
                [],
                |row| row.get(0),
            )
            .expect("count preserved skill");
        assert_eq!(skill_count, 1);
        migrated
            .execute(
                "INSERT INTO skills_mcp_notes
                    (codex_dir, item_kind, item_id, note, updated_at)
                 VALUES
                    ('/tmp/legacy-codex', 'skill', 'legacy-skill', 'my note', '2026-01-02T00:00:00Z')",
                [],
            )
            .expect("write note after migration");
        migrated
            .execute(
                "INSERT INTO active_provider_selections
                    (codex_dir, provider_id, updated_at)
                 VALUES
                    ('/tmp/legacy-codex', 'legacy-provider', '2026-01-02T00:00:00Z')",
                [],
            )
            .expect("write active provider selection after migration");
        drop(migrated);
        remove_test_db(&path);
    }

    #[test]
    fn concurrent_first_opens_initialize_once() {
        let path = test_db_path("concurrent-init");
        let attempts = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(3));
        let mut workers = Vec::new();

        for _ in 0..2 {
            let path = path.clone();
            // Separate initializers model independent Codex-X processes; the
            // SQLite transaction and persistent version still permit one run.
            let initializer = DatabaseInitializer::new();
            let attempts = Arc::clone(&attempts);
            let barrier = Arc::clone(&barrier);
            workers.push(thread::spawn(move || {
                barrier.wait();
                initializer.open_at_with(&path, |conn| {
                    attempts.fetch_add(1, Ordering::SeqCst);
                    thread::sleep(Duration::from_millis(25));
                    conn.execute_batch("CREATE TABLE initialized_once (id INTEGER PRIMARY KEY);")
                        .map_err(|error| CodexxError::Database(error.to_string()))
                })
            }));
        }

        barrier.wait();
        for worker in workers {
            drop(
                worker
                    .join()
                    .expect("join concurrent database opener")
                    .expect("open database concurrently"),
            );
        }
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        remove_test_db(&path);
    }

    #[test]
    fn failed_initialization_can_retry() {
        let path = test_db_path("retry-init");
        let initializer = DatabaseInitializer::new();
        let attempts = AtomicUsize::new(0);

        let error = initializer
            .open_at_with(&path, |_| {
                attempts.fetch_add(1, Ordering::SeqCst);
                Err(CodexxError::Database(
                    "injected transient initialization failure".to_string(),
                ))
            })
            .expect_err("first initialization must fail");
        assert!(error
            .to_string()
            .contains("transient initialization failure"));

        let conn = initializer
            .open_at_with(&path, |conn| {
                attempts.fetch_add(1, Ordering::SeqCst);
                conn.execute_batch("CREATE TABLE retry_succeeded (id INTEGER PRIMARY KEY);")
                    .map_err(|error| CodexxError::Database(error.to_string()))
            })
            .expect("retry initialization");
        drop(conn);
        let conn = initializer
            .open_at_with(&path, |_| {
                attempts.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .expect("open initialized database");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        drop(conn);
        remove_test_db(&path);
    }

    #[test]
    fn initialized_read_connection_does_not_need_a_write_lock() {
        let path = test_db_path("read-with-writer");
        let initializer = DatabaseInitializer::new();
        let writer = initializer.open_at(&path).expect("initialize database");
        writer
            .execute_batch("BEGIN IMMEDIATE")
            .expect("hold database write reservation");

        let reader = initializer
            .open_at(&path)
            .expect("open reader while write reservation is held");
        let count: i64 = reader
            .query_row("SELECT COUNT(*) FROM providers", [], |row| row.get(0))
            .expect("read while another connection holds write reservation");
        assert_eq!(count, 0);

        drop(reader);
        writer
            .execute_batch("ROLLBACK")
            .expect("release write lock");
        drop(writer);
        remove_test_db(&path);
    }

    #[test]
    fn version_ten_database_migrates_to_v11_without_data_loss() {
        let path = test_db_path("v10-to-v11");
        let initializer = DatabaseInitializer::new();
        ensure_directory(path.parent().unwrap()).expect("create test db parent");
        {
            let conn = Connection::open(&path).expect("create v10 db");
            conn.execute_batch(
                "CREATE TABLE providers (
                    id TEXT PRIMARY KEY,
                    provider_name TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    model TEXT NOT NULL,
                    api_key TEXT,
                    toml_config TEXT,
                    wire_api TEXT NOT NULL DEFAULT 'responses',
                    requires_openai_auth INTEGER NOT NULL DEFAULT 1,
                    model_mappings_json TEXT NOT NULL DEFAULT '[]',
                    upstream_api TEXT,
                    source TEXT NOT NULL DEFAULT 'manual',
                    source_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE managed_skills (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT,
                    directory TEXT NOT NULL,
                    source_path TEXT,
                    content_hash TEXT,
                    enabled INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO providers (id, provider_name, base_url, model, created_at, updated_at)
                VALUES ('p1', 'Provider One', 'https://example.com/v1', 'gpt-5', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
                INSERT INTO managed_skills (id, name, directory, enabled, updated_at)
                VALUES ('s1', 'Skill One', 'skill-one', 1, '2026-01-01T00:00:00Z');
                PRAGMA user_version = 10;",
            )
            .expect("seed v10 database");
        }
        let conn = initializer.open_at(&path).expect("migrate v10 to v11");
        assert_eq!(schema_version(&conn).unwrap(), APP_DB_SCHEMA_VERSION);
        let provider_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM providers WHERE id = 'p1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(provider_count, 1);
        let skill_cols = table_column_set(&conn, "managed_skills").unwrap();
        assert!(skill_cols.contains("repo_owner"));
        assert!(skill_cols.contains("repo_name"));
        assert!(skill_cols.contains("repo_branch"));
        assert!(skill_cols.contains("subpath"));
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('app_settings', 'provider_proxy_overrides', 'project_workspaces')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 3);
        drop(conn);
        remove_test_db(&path);
    }
}
