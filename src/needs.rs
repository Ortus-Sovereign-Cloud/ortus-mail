//! The "Needs you" folder (Mail Next UI): mail from people to the person,
//! not read and not answered, and invitations still waiting for the
//! person's answer. Today's start page asks the same question of the last
//! few days ([`from_people`]), so the two cannot drift apart.

use std::sync::Arc;

use ortus_core::api::{answer, ok, ApiError, Method, Route};
use ortus_core::auth::Access;
use ortus_core::instance::Instance;
use ortus_core::storage::{AsyncStore, BoxFuture, StoreResult};
use rust_web_server::prelude::*;
use serde_json::{json, Value};

/// Inbox messages looked at for mail from people (newest first).
const SCAN_PEOPLE: usize = 500;
/// Inbox messages with an invitation looked at (newest first).
const SCAN_INVITES: usize = 200;

/// A message that waits for the person.
pub(crate) struct Waiting {
    pub id: String,
    pub thread: String,
    pub from: String,
    pub name: String,
    pub subject: String,
    pub received_at: i64,
    pub attachments: i64,
}

/// The person's addresses, lower case: their mail addresses and their
/// account's.
pub(crate) async fn mine(store: &dyn AsyncStore, user: &str) -> StoreResult<Vec<String>> {
    let mut out: Vec<String> = store
        .query(
            "SELECT address FROM mail_addresses WHERE user_id = $1",
            &[user.into()],
        )
        .await?
        .iter()
        .filter_map(|r| r.text(0).map(str::to_lowercase))
        .collect();
    if let Some(account) = ortus_core::auth::accounts::by_id(store, user).await? {
        out.push(account.email.to_lowercase());
    }
    Ok(out)
}

/// Whether one of `flags` (an entry's) says the person has dealt with it.
fn dealt_with(flags: &str, also_seen: bool) -> bool {
    flags.contains("\\Answered")
        || flags.contains("\\Deleted")
        || (also_seen && flags.contains("\\Seen"))
}

/// Mail in the inbox from people (not machines, not the person), to the
/// person, not read and not answered, received after `after`: of the
/// newest `scan` messages, at most `most`, newest first.
pub(crate) async fn from_people(
    store: &dyn AsyncStore,
    user: &str,
    mine: &[String],
    after: i64,
    scan: usize,
    most: usize,
) -> StoreResult<Vec<Waiting>> {
    let rows = store
        .query(
            &format!("SELECT m.id, m.thread_id, m.from_addr, m.from_name, m.subject, m.recipients, e.flags, m.received_at, m.attachments FROM mail_entries e JOIN mail_messages m ON m.id = e.message JOIN mail_mailboxes b ON b.id = e.mailbox_id WHERE b.user_id = $1 AND b.role = 'inbox' AND m.received_at > $2 AND m.spam = 0 AND m.category = 'important' ORDER BY m.received_at DESC LIMIT {scan}"),
            &[user.into(), after.into()],
        )
        .await?;
    let mut out = Vec::new();
    for r in &rows {
        let from = r.text(2).unwrap_or_default().to_lowercase();
        if mine.contains(&from)
            || crate::catchup::automated(&from)
            || dealt_with(r.text(6).unwrap_or_default(), true)
        {
            continue;
        }
        let to_me = serde_json::from_str::<Vec<String>>(r.text(5).unwrap_or("[]"))
            .unwrap_or_default()
            .iter()
            .any(|a| mine.contains(&a.to_lowercase()));
        if !to_me {
            continue;
        }
        out.push(Waiting {
            id: r.text(0).unwrap_or_default().to_string(),
            thread: r.text(1).unwrap_or_default().to_string(),
            from,
            name: r.text(3).unwrap_or_default().to_string(),
            subject: r.text(4).unwrap_or_default().to_string(),
            received_at: r.int(7).unwrap_or_default(),
            attachments: r.int(8).unwrap_or_default(),
        });
        if out.len() == most {
            break;
        }
    }
    Ok(out)
}

/// An invitation (as [`crate::invites::shown`] tells it) that still waits
/// for the person's answer.
pub(crate) fn invite_waits(invite: &Value) -> bool {
    invite["method"] != "REPLY"
        && invite["method"] != "CANCEL"
        && invite["cancelled"] != true
        && invite["inCalendar"] == true
        && invite["answer"] == "NEEDS-ACTION"
}

/// Invitations in the inbox the person has not answered yet (read or not),
/// newest first: ids and when each came. Only messages whose invitation
/// was noted at delivery are read.
async fn invites(
    instance: &Arc<Instance>,
    user: &str,
    mine: &[String],
) -> StoreResult<Vec<(String, i64)>> {
    let rows = instance
        .store
        .query(
            &format!("SELECT m.id, m.from_addr, e.flags, m.received_at, m.blob FROM mail_entries e JOIN mail_messages m ON m.id = e.message JOIN mail_mailboxes b ON b.id = e.mailbox_id WHERE b.user_id = $1 AND b.role = 'inbox' AND m.spam = 0 AND m.heads LIKE '%\"invite\":true%' ORDER BY m.received_at DESC LIMIT {SCAN_INVITES}"),
            &[user.into()],
        )
        .await?;
    let wanted: Vec<Option<String>> = rows
        .iter()
        .map(|r| {
            let from = r.text(1).unwrap_or_default().to_lowercase();
            let skip = mine.contains(&from) || dealt_with(r.text(2).unwrap_or_default(), false);
            (!skip).then(|| r.text(4).unwrap_or_default().to_string())
        })
        .collect();
    let mut out = Vec::new();
    for (start, chunk) in wanted.chunks(crate::catchup::AT_ONCE).enumerate() {
        let raws = crate::catchup::read_all(instance, chunk).await;
        for (offset, raw) in raws.into_iter().enumerate() {
            let Some(raw) = raw else { continue };
            let Some(invite) = crate::invites::shown(instance, user, &raw).await else {
                continue;
            };
            if invite_waits(&invite) {
                let r = &rows[start * crate::catchup::AT_ONCE + offset];
                out.push((
                    r.text(0).unwrap_or_default().to_string(),
                    r.int(3).unwrap_or_default(),
                ));
            }
        }
    }
    Ok(out)
}

/// The ids in "Needs you", newest first.
pub async fn needs_you(instance: &Arc<Instance>, user: &str) -> StoreResult<Vec<String>> {
    let s = instance.store.as_ref();
    let mine = mine(s, user).await?;
    let mut all: Vec<(String, i64)> = from_people(s, user, &mine, 0, SCAN_PEOPLE, SCAN_PEOPLE)
        .await?
        .into_iter()
        .map(|w| (w.id, w.received_at))
        .collect();
    for (id, at) in invites(instance, user, &mine).await? {
        if !all.iter().any(|(x, _)| *x == id) {
            all.push((id, at));
        }
    }
    all.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(all.into_iter().map(|(id, _)| id).collect())
}

async fn handle(request: &Request, instance: &Arc<Instance>) -> Result<Response, ApiError> {
    let me = ortus_core::auth::current(request, instance)
        .await
        .ok_or_else(ApiError::sign_in)?
        .user;
    let ids = needs_you(instance, &me.id).await?;
    // The installation's own mail domains: a sender in none of them is
    // marked as outside.
    let domains: Vec<String> = instance
        .store
        .query("SELECT domain FROM mail_domains ORDER BY domain", &[])
        .await?
        .iter()
        .filter_map(|r| r.text(0).map(str::to_lowercase))
        .collect();
    Ok(ok(&json!({ "ids": ids, "domains": domains })))
}

fn h_needs(
    request: Request,
    _: PathParams,
    _: ConnectionInfo,
    instance: Arc<Instance>,
) -> BoxFuture<'static, Response> {
    Box::pin(async move { answer(&request, handle(&request, &instance).await) })
}

pub fn routes() -> Vec<Route> {
    vec![Route {
        method: Method::Get,
        path: "/mail/needs-you",
        id: "mailNeedsYou",
        tag: "mail",
        summary: "The ids of the mail in \"Needs you\" (from people to one, not read and not answered, and invitations waiting for an answer), newest first, and the installation's own mail domains.",
        access: Access::Signed,
        response: || json!({"type": "object"}),
        handler: h_needs,
    }]
}
