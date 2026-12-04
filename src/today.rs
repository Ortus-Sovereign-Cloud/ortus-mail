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
    let mut mine: Vec<String> = s
        .query(
            "SELECT address FROM mail_addresses WHERE user_id = $1",
            &[user.into()],
        )
        .await
        .map_err(e)?
        .iter()
        .filter_map(|r| r.text(0).map(str::to_lowercase))
        .collect();
    if let Some(account) = ortus_core::auth::accounts::by_id(s, user)
        .await
        .map_err(e)?
    {
        mine.push(account.email.to_lowercase());
    }
    let rows = s
        .query(
            "SELECT m.thread_id, m.from_addr, m.from_name, m.subject, m.recipients, e.flags, m.received_at, m.attachments FROM mail_entries e JOIN mail_messages m ON m.id = e.message JOIN mail_mailboxes b ON b.id = e.mailbox_id WHERE b.user_id = $1 AND b.role = 'inbox' AND m.received_at > $2 AND m.spam = 0 AND m.category = 'important' ORDER BY m.received_at DESC LIMIT 60",
            &[user.into(), (now - DAYS * 86_400_000).into()],
        )
        .await
        .map_err(e)?;
    let mut needs = Vec::new();
    for r in &rows {
        let from = r.text(1).unwrap_or_default().to_lowercase();
        let flags = r.text(5).unwrap_or_default();
        if mine.contains(&from)
            || crate::catchup::automated(&from)
            || ["\\Seen", "\\Answered", "\\Deleted"]
                .iter()
                .any(|f| flags.contains(f))
        {
            continue;
        }
        let to_me = serde_json::from_str::<Vec<String>>(r.text(4).unwrap_or("[]"))
            .unwrap_or_default()
            .iter()
            .any(|a| mine.contains(&a.to_lowercase()));
        if !to_me {
            continue;
        }
        let name = r.text(2).unwrap_or_default();
        let subject = r.text(3).unwrap_or_default();
        let attachments = r.int(7).unwrap_or(0);
        needs.push(Item {
            kind: "mail".into(),
            title: if subject.trim().is_empty() {
                from.clone()
            } else {
                subject.to_string()
            },
            detail: if name.is_empty() {
                from
            } else {
                name.to_string()
            },
            at: r.int(6).unwrap_or(now),
            due: None,
            path: format!(
                "/mail?thread={}",
                urlencoding(r.text(0).unwrap_or_default())
            ),
            count: (attachments > 0).then_some(attachments),
        });
        if needs.len() == MOST {
            break;
        }
    }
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
