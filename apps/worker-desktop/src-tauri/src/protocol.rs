use std::{
    collections::HashMap,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
    time::Duration,
};

pub(crate) struct PendingReplies<T> {
    next_id: u64,
    senders: HashMap<u64, Sender<T>>,
}

impl<T> Default for PendingReplies<T> {
    fn default() -> Self {
        Self { next_id: 0, senders: HashMap::new() }
    }
}

impl<T> PendingReplies<T> {
    pub(crate) fn reserve(&mut self) -> Result<(u64, Receiver<T>), String> {
        if self.senders.len() >= 16 {
            return Err("Too many OpenPick operations are already waiting".into());
        }
        // A JSON number must be exactly representable in JavaScript.
        if self.next_id >= (1_u64 << 53) - 1 {
            return Err("OpenPick request ID space exhausted".into());
        }
        self.next_id += 1;
        let (sender, receiver) = mpsc::channel();
        self.senders.insert(self.next_id, sender);
        Ok((self.next_id, receiver))
    }

    pub(crate) fn complete(&mut self, id: u64, value: T) {
        if let Some(sender) = self.senders.remove(&id) {
            let _ = sender.send(value);
        }
    }

    pub(crate) fn cancel(&mut self, id: u64) {
        self.senders.remove(&id);
    }

    pub(crate) fn disconnect(&mut self) {
        self.senders.clear();
    }
}

pub(crate) fn wait<T>(
    receiver: Receiver<T>,
    duration: Duration,
    mutation: bool,
) -> Result<T, String> {
    receiver.recv_timeout(duration).map_err(|error| match (error, mutation) {
        (RecvTimeoutError::Timeout, true) =>
            "Catalog request timed out and may still finish. Refresh the catalog and verify the result before retrying.".into(),
        (RecvTimeoutError::Disconnected, true) =>
            "Worker disconnected. The catalog change may have been applied; refresh and verify before retrying.".into(),
        (RecvTimeoutError::Timeout, false) => "Worker request timed out; the Worker was not restarted.".into(),
        (RecvTimeoutError::Disconnected, false) => "Worker sidecar disconnected".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_mutation_is_not_replayed_and_late_reply_never_crosses_requests() {
        let mut protocol = PendingReplies::default();
        let (expired, response) = protocol.reserve().unwrap();
        let failure = wait(response, Duration::ZERO, true).unwrap_err();
        assert!(failure.contains("verify"));
        protocol.cancel(expired);

        // The same live sidecar transport can answer status before/after a delayed reply.
        let (status, response) = protocol.reserve().unwrap();
        assert_eq!(status, expired + 1);
        protocol.complete(expired, "late mutation result");
        protocol.complete(status, "worker still running");
        assert_eq!(wait(response, Duration::ZERO, false).unwrap(), "worker still running");
    }

    #[test]
    fn supports_independent_requests_finishing_out_of_order() {
        let mut protocol = PendingReplies::default();
        let (upload, upload_response) = protocol.reserve().unwrap();
        let (status, status_response) = protocol.reserve().unwrap();
        protocol.complete(status, "running");
        assert_eq!(wait(status_response, Duration::ZERO, false).unwrap(), "running");
        protocol.complete(upload, "saved");
        assert_eq!(wait(upload_response, Duration::ZERO, true).unwrap(), "saved");
    }
}
