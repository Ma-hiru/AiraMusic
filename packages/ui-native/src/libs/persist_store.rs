use crate::libs::store::{Store, StoreItem};
use gpui::{App, Global};
use serde_json::Value;
use std::path::{Path, PathBuf};

const FILE_NAME: &str = "store.json";

pub struct PersistStore {
    dir: PathBuf,
    inner: Option<Value>,
    changed: bool,
}
impl PersistStore {
    pub fn new(dir: impl AsRef<Path>) -> anyhow::Result<Self> {
        let dir = dir.as_ref().to_path_buf();

        if dir.exists() && dir.is_file() {
            anyhow::bail!("persist store dir is a file")
        } else if !dir.exists() {
            std::fs::create_dir_all(&dir)?;
        }

        let mut store = Self {
            dir,
            inner: None,
            changed: false,
        };
        store.init()?;

        Ok(store)
    }

    pub fn from_global(cx: &mut App) -> &mut PersistStore {
        cx.global_mut::<PersistStore>()
    }

    fn init(&mut self) -> anyhow::Result<()> {
        if !self.exists() {
            std::fs::write(self.path(), "{}")?;
        }
        if self.inner.is_none() {
            let content = std::fs::read_to_string(self.path())?;
            self.inner = serde_json::from_str(&content)?;
        }
        Ok(())
    }

    fn path(&self) -> PathBuf {
        self.dir.join(FILE_NAME)
    }

    fn exists(&self) -> bool {
        self.path().exists()
    }

    pub(crate) fn sync(&mut self) -> anyhow::Result<()> {
        if self.changed {
            let content = serde_json::to_string(&self.inner)?;
            std::fs::write(self.path(), &content)?;
            self.changed = false;
        }
        Ok(())
    }

    fn read(&mut self, key: impl Into<String>) -> anyhow::Result<Option<&Value>> {
        self.sync()?;
        Ok(self.inner.as_ref().and_then(|v| v.get(key.into())))
    }

    fn write(&mut self, key: impl Into<String>, value: Value) {
        self.inner
            .as_mut()
            .and_then(|v| v.as_object_mut())
            .and_then(|v| v.insert(key.into(), value));
        self.changed = true;
    }

    fn remove(&mut self, key: impl Into<String>) {
        self.inner
            .as_mut()
            .and_then(|v| v.as_object_mut())
            .and_then(|v| v.remove(&key.into()));
        self.changed = true;
    }

    fn has_key(&mut self, key: impl Into<String>) -> bool {
        self.inner
            .as_ref()
            .and_then(|v| v.get(key.into()))
            .is_some()
    }
}
impl Global for PersistStore {}
impl Drop for PersistStore {
    fn drop(&mut self) {
        if let Err(err) = self.sync() {
            tracing::error!("sync persist store failed: {:?}", err)
        }
    }
}
impl Store for PersistStore {
    fn get<T: StoreItem>(&mut self) -> Option<T> {
        match self.read(T::key()) {
            Ok(value) => value.and_then(|value| match serde_json::from_value::<T>(value.clone()) {
                Ok(data) => Some(data),
                Err(err) => {
                    tracing::error!("persist store deserialize failed: {:?}", err);
                    None
                }
            }),
            Err(err) => {
                tracing::error!("read persist store failed: {:?}", err);
                None
            }
        }
    }

    fn set<T: StoreItem>(&mut self, value: T) -> bool {
        match serde_json::to_value(value) {
            Ok(value) => {
                self.write(T::key(), value);
                true
            }
            Err(err) => {
                tracing::error!("persist store serialize failed: {:?}", err);
                false
            }
        }
    }

    fn has_key<T: StoreItem>(&mut self) -> bool {
        self.has_key(T::key())
    }

    fn remove<T: StoreItem>(&mut self) {
        self.remove(T::key());
    }
}
