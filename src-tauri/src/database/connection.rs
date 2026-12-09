use rusqlite::{Connection, OpenFlags, Result};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};
use crate::database::migrations::MigrationManager;

pub type DbConnection = Arc<Mutex<Connection>>;

pub struct DatabaseManager {
    connection: DbConnection,
    db_path: PathBuf,
}

impl DatabaseManager {
    pub async fn new(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let app_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data dir: {}", e))?;

        std::fs::create_dir_all(&app_dir)
            .map_err(|e| format!("Failed to create app data dir: {}", e))?;

        let db_path = app_dir.join("telemedicine.db");

        let conn = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;

        Self::configure_connection(&conn)?;

        let manager = Self {
            connection: Arc::new(Mutex::new(conn)),
            db_path,
        };

        manager.run_migrations().await?;
        Ok(manager)
    }

    fn configure_connection(conn: &Connection) -> Result<(), Box<dyn std::error::Error>> {
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA cache_size = -10000;
             PRAGMA temp_store = MEMORY;
             PRAGMA mmap_size = 268435456;"
        )?;
        Ok(())
    }

    pub async fn run_migrations(&self) -> Result<(), Box<dyn std::error::Error>> {
        let migration_manager = MigrationManager::new();
        let conn = self.connection.lock().unwrap();
        migration_manager.run_migrations(&*conn)?;
        Ok(())
    }

    pub fn get_connection(&self) -> DbConnection {
        self.connection.clone()
    }

    pub fn get_db_path(&self) -> &PathBuf {
        &self.db_path
    }
}

static mut DATABASE_MANAGER: Option<DatabaseManager> = None;
static INIT: std::sync::Once = std::sync::Once::new();

pub async fn init_database(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let manager = DatabaseManager::new(app).await?;
    unsafe {
        INIT.call_once(|| {
            DATABASE_MANAGER = Some(manager);
        });
    }
    Ok(())
}

pub fn try_get_database() -> Result<&'static DatabaseManager, String> {
    unsafe {
        DATABASE_MANAGER.as_ref().ok_or_else(|| "本地数据库正在初始化，请稍后再试".to_string())
    }
}

pub fn get_database() -> &'static DatabaseManager {
    unsafe {
        DATABASE_MANAGER.as_ref().expect("Database not initialized")
    }
}
