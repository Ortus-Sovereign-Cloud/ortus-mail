//! What waits in mail for the start page (core's Today): mail from people,
//! to the person, not read and not answered, from the last three days.

use ortus_core::instance::Instance;
use ortus_core::today::{Item, Today};

/// How far back unread mail still counts as waiting.
const DAYS: i64 = 3;
/// How many mails Today gets at most.
const MOST: usize = 5;

pub async fn today(instance: &Instance, user: &str, now: i64) -> Result<Today, String> {
    let s = instance.store.as_ref();
    let e = |e: ortus_core::storage::StoreError| e.to_string();
    let mine = crate::needs::mine(s, user).await.map_err(e)?;
    let waiting = crate::needs::from_people(s, user, &mine, now - DAYS * 86_400_000, 60, MOST)
        .await
        .map_err(e)?;
    let needs = waiting
        .into_iter()
        .map(|w| Item {
            kind: "mail".into(),
            title: if w.subject.trim().is_empty() {
                w.from.clone()
            } else {
                w.subject
            },
            detail: if w.name.is_empty() { w.from } else { w.name },
            at: w.received_at,
            due: None,
            path: format!("/mail?thread={}", urlencoding(&w.thread)),
            count: (w.attachments > 0).then_some(w.attachments),
        })
        .collect();
    Ok(Today {
        needs,
        ..Today::default()
    })
}

/// A thread id as it goes in an address (ids are letters, digits and a
/// few marks; anything else is escaped).
fn urlencoding(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}
