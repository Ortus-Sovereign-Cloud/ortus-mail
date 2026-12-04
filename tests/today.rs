//! Mail on the start page (core's Today), on both shapes: mail from
//! people, to the person, unread and unanswered; not alerts, not mail to
//! a list, not what was read.

mod common;

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::testing_auth::signed_in;
use ortus_core::runtime::block_on;
use ortus_mail::store;
use rust_web_server::test_client::TestClient;
use serde_json::Value;

fn mail(from: &str, to: &str, subject: &str, attachment: bool) -> Vec<u8> {
    let id = subject.replace(' ', "");
    if attachment {
        return format!("From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nMessage-ID: <{id}@x>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nSee attached.\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=\"slab.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--b--\r\n").into_bytes();
    }
    format!(
        "From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nMessage-ID: <{id}@x>\r\n\r\nHello.\r\n"
    )
    .into_bytes()
}

#[test]
fn today_lists_mail_that_waits_for_the_person() {
    for (name, base, _keep) in common::installations() {
        let instance = ortus_core::instance::testing_store::instance(
            Arc::clone(&base.store),
            ortus_mail::apps(),
        );
        let s = instance.store.as_ref();
        let token = signed_in(&instance, "olena@ministry.example", Role::Member);
        block_on(ortus_mail::domains::add(&instance, "ministry.example")).unwrap();
        let olena = block_on(ortus_core::auth::accounts::by_email(
            s,
            "olena@ministry.example",
        ))
        .unwrap()
        .unwrap()
        .id;
        let inbox = block_on(store::by_role(s, &olena, "inbox")).unwrap();
        let deliver = |raw: Vec<u8>, flags: &[&str]| {
            block_on(store::deliver(
                &instance, &olena, &inbox.id, &raw, flags, None, 0,
            ))
            .unwrap();
        };
        let me = "olena@ministry.example";
        deliver(
            mail("Jonas Berg <jonas@berg.example>", me, "Slab comments", true),
            &[],
        );
        deliver(
            mail("River Authority <alerts@river.example>", me, "Gauge", false),
            &[],
        );
        deliver(
            mail(
                "Anna Kowalska <anna@regional.example>",
                me,
                "Read already",
                false,
            ),
            &["\\Seen"],
        );
        deliver(
            mail(
                "Ana Ferreira <ana@x.example>",
                "team@x.example",
                "To a list",
                false,
            ),
            &[],
        );
        let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
        let today: Value = serde_json::from_slice(
            client
                .get("/api/v1/today")
                .header("Authorization", &format!("Bearer {token}"))
                .send()
                .body_bytes(),
        )
        .unwrap();
        let needs = today["needs"].as_array().unwrap();
        assert_eq!(1, needs.len(), "{name}: {today}");
        assert_eq!("mail", needs[0]["kind"]);
        assert_eq!("Slab comments", needs[0]["title"]);
        assert_eq!("Jonas Berg", needs[0]["detail"]);
        assert_eq!(1, needs[0]["count"], "one attachment");
        assert!(
            needs[0]["path"]
                .as_str()
                .unwrap()
                .starts_with("/mail?thread="),
            "{today}"
        );
    }
}
