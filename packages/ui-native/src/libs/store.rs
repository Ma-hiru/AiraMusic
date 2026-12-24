use serde::Serialize;
use serde::de::DeserializeOwned;
use std::fmt::Debug;
use std::ops::{Deref, DerefMut};

pub trait Store: Sized {
    fn get<T: StoreItem>(&mut self) -> Option<T>;
    fn set<T: StoreItem>(&mut self, value: T) -> bool;
    fn has_key<T: StoreItem>(&mut self) -> bool;
    fn remove<T: StoreItem>(&mut self);
    fn entry<T: StoreItem>(&mut self) -> StoreEntry<'_, Self, T> {
        let item = self.get::<T>();
        StoreEntry { store: self, item }
    }
    fn entry_with_default<T: StoreItem + Default>(&mut self) -> StoreEntryWithDefault<'_, Self, T> {
        let item = self.get::<T>();
        match item {
            Some(item) => StoreEntryWithDefault { store: self, item },
            None => StoreEntryWithDefault {
                store: self,
                item: T::default(),
            },
        }
    }
}

pub trait StoreItem: Serialize + DeserializeOwned + Clone + Debug {
    fn key() -> &'static str;
}

pub struct StoreEntry<'a, S: Store, I: StoreItem> {
    store: &'a mut S,
    item: Option<I>,
}
impl<S: Store, I: StoreItem> StoreEntry<'_, S, I> {
    fn sync(&mut self) {
        if let Some(item) = self.item.as_ref() {
            tracing::info!("syncing store: {:?} with {:?}", I::key(), item);
            self.store.set(item.clone());
        } else {
            tracing::info!("syncing store: {:?} with None (skipped)", I::key());
        }
    }
}
impl<S: Store, I: StoreItem> DerefMut for StoreEntry<'_, S, I> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.item
    }
}
impl<S: Store, I: StoreItem> Deref for StoreEntry<'_, S, I> {
    type Target = Option<I>;

    fn deref(&self) -> &Self::Target {
        &self.item
    }
}
impl<S: Store, I: StoreItem> Drop for StoreEntry<'_, S, I> {
    fn drop(&mut self) {
        tracing::info!("drop store entry, syncing store: {:?}", I::key());
        self.sync();
    }
}

pub struct StoreEntryWithDefault<'a, S: Store, I: StoreItem> {
    store: &'a mut S,
    item: I,
}
impl<S: Store, I: StoreItem> StoreEntryWithDefault<'_, S, I> {
    fn sync(&mut self) {
        tracing::info!("syncing store: {:?} with {:?}", I::key(), self.item);
        self.store.set(self.item.clone());
    }
}
impl<S: Store, I: StoreItem> DerefMut for StoreEntryWithDefault<'_, S, I> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.item
    }
}
impl<S: Store, I: StoreItem> Deref for StoreEntryWithDefault<'_, S, I> {
    type Target = I;

    fn deref(&self) -> &Self::Target {
        &self.item
    }
}
impl<S: Store, I: StoreItem> Drop for StoreEntryWithDefault<'_, S, I> {
    fn drop(&mut self) {
        tracing::info!("drop store entry, syncing store: {:?}", I::key());
        self.sync();
    }
}
