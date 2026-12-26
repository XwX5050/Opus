//! One live subprocess per conversation. An IPC run ID expires with its turn,
//! while the local conversation ID and the provider's own ID survive it.
use super::{archive, process::Live, AssistantEvent, Choice, Failure, Provider, Runs, Turn};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{oneshot, Mutex};

// The six providers can all remain open. Bound additional idle processes for
// recent chats without deleting those conversations or their resume links.
const MAX_LIVE: usize = 8;

#[derive(Default)]
struct State {
    provider: Option<Provider>,
    client: Option<Live>,
    binding: Option<(String, Option<Choice>)>,
}

impl State {
    async fn record(
        &mut self,
        store: Option<&archive::Store>,
        id: &str,
        provider: Provider,
        client: &Live,
        choice: &Choice,
    ) -> Result<(), Failure> {
        let Some(native) = client.native_id() else {
            return Ok(());
        };
        // A cancelled settings change may have taken effect. Only remember
        // controls that the live peer actually confirmed. This matters when
        // a later ACP resume returns no settings at all.
        let previous = self
            .binding
            .as_ref()
            .filter(|old| old.0 == native)
            .and_then(|old| old.1.as_ref());
        let confirmed = client
            .confirmed_acp_choice(choice)
            .or_else(|| previous.and_then(|old| client.confirmed_acp_choice(old)));
        let next = (native.to_owned(), confirmed);
        if self.binding.as_ref() != Some(&next) {
            if let Some(store) = store {
                let store = store.clone();
                let id = id.to_owned();
                let (native, confirmed) = next.clone();
                tokio::task::spawn_blocking(move || {
                    store.bind_choice(&id, provider, &native, confirmed.as_ref())
                })
                .await
                .map_err(|_| Failure::Storage)??;
            }
            self.binding = Some(next);
        }
        Ok(())
    }
}

pub(super) struct Slot {
    id: String,
    state: Arc<Mutex<State>>,
}

impl Slot {
    pub(super) async fn close(self) {
        self.state.lock().await.client.take();
    }
}

// Retain the latest worker of each provider. Making many new chats with
// one CLI must not discard an unrelated CLI's only copy of source context.
fn idle_slot(slots: &VecDeque<Slot>, incoming: Provider) -> Option<usize> {
    let mut recent = vec![incoming];
    let mut oldest = None;
    for (index, slot) in slots.iter().enumerate().rev() {
        if Arc::strong_count(&slot.state) != 1 {
            continue;
        }
        let Ok(state) = slot.state.try_lock() else {
            continue;
        };
        let Some(provider) = state.provider.filter(|_| state.client.is_some()) else {
            return Some(index);
        };
        if recent.contains(&provider) {
            oldest = Some(index);
        } else {
            recent.push(provider);
        }
    }
    oldest
}

impl Runs {
    fn attach(
        &self,
        run: &str,
        id: &str,
        provider: Provider,
    ) -> Result<Arc<Mutex<State>>, Failure> {
        archive::validate_id(id)?;
        let mut registry = self.lock();
        if registry.removed.iter().any(|old| old == id) || !registry.active.contains_key(run) {
            return Err(Failure::Cancelled);
        }
        if registry
            .active
            .values()
            .any(|other| other.chat.as_deref() == Some(id))
        {
            return Err(Failure::Busy);
        }
        let slot = if let Some(i) = registry.chats.iter().position(|slot| slot.id == id) {
            registry.chats.remove(i).ok_or(Failure::Invalid)?
        } else {
            if registry.chats.len() >= MAX_LIVE {
                let oldest = idle_slot(&registry.chats, provider).ok_or(Failure::Busy)?;
                registry.chats.remove(oldest);
            }
            Slot {
                id: id.to_owned(),
                state: Arc::default(),
            }
        };
        registry.active.get_mut(run).ok_or(Failure::Cancelled)?.chat = Some(id.to_owned());
        let state = Arc::clone(&slot.state);
        registry.chats.push_back(slot);
        Ok(state)
    }

    pub(super) fn release(&self, id: &str) -> Option<Slot> {
        let mut registry = self.lock();
        if registry.removed.len() >= 128 {
            registry.removed.pop_front();
        }
        registry.removed.push_back(id.to_owned());
        if let Some(run) = registry
            .active
            .iter()
            .find_map(|(key, run)| (run.chat.as_deref() == Some(id)).then(|| key.clone()))
        {
            if let Some(running) = registry.active.remove(&run) {
                let _ = running.stop.send(());
            }
        }
        let pos = registry.chats.iter().position(|slot| slot.id == id)?;
        registry.chats.remove(pos)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn submit(
        &self,
        mut turn: Turn<'_>,
        id: &str,
        provider: Provider,
        paths: &[PathBuf],
        store: Option<&archive::Store>,
        prompt: &str,
        choice: Choice,
        mut emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
    ) -> Result<String, Failure> {
        choice.validate(provider)?;
        let slot = self.attach(turn.id, id, provider)?;
        // Stop can race with Enter. Wait for that same worker to finish its
        // interrupt handshake, without holding the global registry lock.
        let mut state = tokio::select! {
            biased;
            _ = &mut turn.cancel => return Err(Failure::Cancelled),
            lock = slot.lock() => lock,
        };
        if state.provider.is_some_and(|bound| bound != provider) {
            return Err(Failure::Invalid);
        }
        if let Some(client) = state.client.as_mut() {
            if !client.reusable() || client.closed().await {
                state.client = None;
            }
        }
        let mut recovered = None;
        if state.client.is_none() {
            if let Some(store) = store {
                state.binding = store.resume_choice(id, provider)?;
                if state.binding.is_none() && !turn.reference_followup {
                    recovered = recover(store, id, provider, prompt).await?;
                }
            }
            // A reference delivery is meaningless in an unrelated session:
            // never send pages without the original task and permissions.
            if turn.reference_followup && state.binding.is_none() {
                return Err(Failure::ResumeUnavailable);
            }
        }
        // A mismatched, stale request must not reserve this conversation
        // for the wrong provider before checking the durable binding.
        state.provider = Some(provider);
        loop {
            if turn.cancel.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
                return Err(Failure::Cancelled);
            }
            let restoring =
                state.client.is_none() && state.binding.is_some() && recovered.is_none();
            let mut client = if let Some(client) = state.client.take() {
                client
            } else {
                let binding = state.binding.as_ref().filter(|_| restoring);
                let native = binding.map(|b| b.0.as_str());
                let saved = binding.and_then(|b| b.1.clone());
                let client = self
                    .families
                    .open(provider, paths, store, id, &choice, native, saved)?;
                if recovered.is_some() {
                    emit(AssistantEvent::Restored { restored: true })?;
                }
                client
            };
            let result = client
                .chat(
                    provider,
                    recovered.as_deref().unwrap_or(prompt),
                    choice.clone(),
                    &mut turn.cancel,
                    &mut emit,
                )
                .await;
            // Text recovery is provisional until it actually succeeds.
            // Selection failure or a cancelled write must never replace a
            // previous conversation with the new blank worker.
            if recovered.is_some() && result.is_err() {
                return result;
            }
            // This error is reserved for an explicit rejection BEFORE any
            // prompt was sent. Never retry an ambiguous transport failure.
            if restoring && result == Err(Failure::ResumeUnavailable) && !turn.reference_followup {
                drop(client);
                let store = store.ok_or(Failure::ResumeUnavailable)?;
                recovered = Some(
                    recover(store, id, provider, prompt)
                        .await?
                        .ok_or(Failure::ResumeUnavailable)?,
                );
                continue;
            }
            if result.is_ok() || (!restoring && state.binding.is_some() && client.reusable()) {
                state.record(store, id, provider, &client, &choice).await?;
            }
            if client.reusable() && result != Err(Failure::ResumeUnavailable) {
                state.client = Some(client);
            }
            return result;
        }
    }
}

async fn recover(
    store: &archive::Store,
    id: &str,
    provider: Provider,
    prompt: &str,
) -> Result<Option<String>, Failure> {
    let store = store.clone();
    let id = id.to_owned();
    let prompt = prompt.to_owned();
    tokio::task::spawn_blocking(move || store.recover(&id, provider, &prompt))
        .await
        .map_err(|_| Failure::Storage)?
}
