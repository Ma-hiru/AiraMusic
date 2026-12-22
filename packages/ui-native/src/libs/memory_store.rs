use crate::libs::store::{Store, StoreItem};
use gpui::{App, Global};
use serde_json::Value;

pub struct MemoryStore {
    inner: Value,
}
impl MemoryStore {
    pub fn new() -> Self {
        Self {
            inner: serde_json::from_str("{}").expect("memory store init failed"),
        }
    }

    pub fn from_global(cx: &mut App) -> &mut MemoryStore {
        cx.global_mut::<MemoryStore>()
    }

    fn read(&mut self, key: impl Into<String>) -> Option<&Value> {
        self.inner.get(key.into())
    }

    fn write(&mut self, key: impl Into<String>, value: Value) {
        self.inner
            .as_object_mut()
            .and_then(|v| v.insert(key.into(), value));
    }

    fn remove(&mut self, key: impl Into<String>) {
        self.inner
            .as_object_mut()
            .and_then(|v| v.remove(&key.into()));
    }

    fn has_key(&mut self, key: impl Into<String>) -> bool {
        self.inner.get(key.into()).is_some()
    }
}
impl Default for MemoryStore {
    fn default() -> Self {
        Self::new()
    }
}
impl Global for MemoryStore {}
impl Store for MemoryStore {
    fn get<T: StoreItem>(&mut self) -> Option<T> {
        self.read(T::key())
            .and_then(|value| match serde_json::from_value::<T>(value.clone()) {
                Ok(data) => Some(data),
                Err(err) => {
                    tracing::error!("memory store deserialize failed: {:?}", err);
                    None
                }
            })
    }

    fn set<T: StoreItem>(&mut self, value: T) -> bool {
        match serde_json::to_value(value) {
            Ok(value) => {
                self.write(T::key(), value);
                true
            }
            Err(err) => {
                tracing::error!("memory store serialize failed: {:?}", err);
                false
            }
        }
    }

    fn has_key<T: StoreItem>(&mut self) -> bool {
        self.has_key(T::key())
    }

    fn remove<T: StoreItem>(&mut self) {
        self.remove(T::key())
    }
}
