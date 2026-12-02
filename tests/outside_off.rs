//! Mail to outside addresses switched off (ORTUS_MAIL_OUTSIDE=off, no
//! relay): a hosted service before its relay exists never delivers from
//! its own address; the sender gets it back with the reason.

mod common;

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::testing_auth::signed_in;
use ortus_core::program::{now_ms, AppWorker};
use ortus_core::runtime::block_on;
use ortus_mail::send::{self, Outgoing};

#[test]
fn outside_mail_comes_back_when_switched_off() {
    unsafe {
        std::env::remove_var("ORTUS_MAIL_RELAY");
        std::env::set_var("ORTUS_MAIL_OUTSIDE", "off");
        std::env::set_var("ORTUS_MAIL_HOSTNAME", "mail.ministry.example");
    }
    let (_, a, _keep) = common::installations().remove(0);
    signed_in(&a, "olena@ministry.example", Role::Member);
    let olena = block_on(ortus_core::auth::accounts::by_email(
        a.store.as_ref(),
        "olena@ministry.example",
    ))
    .unwrap()
    .unwrap()
    .id;
    block_on(ortus_mail::domains::add(&a, "ministry.example")).unwrap();
    let to = vec!["anna@elsewhere.example".to_string()];
    let raw = format!("From: Olena <olena@ministry.example>\r\nTo: anna@elsewhere.example\r\nSubject: outside\r\nDate: Fri, 20 Nov 2026 09:00:00 +0000\r\nMessage-ID: <off-{}@ministry.example>\r\n\r\nHello.\r\n", now_ms()).into_bytes();
    let out = Outgoing {
        user: &olena,
        from: "olena@ministry.example",
        to: &to,
        raw: &raw,
        label: None,
        reason: None,
    };
    block_on(send::send(&a, &out)).unwrap();
    let worker = AppWorker::new(Arc::clone(&a), "test");
    for _ in 0..50 {
        if !block_on(worker.tick(now_ms())).unwrap() {
            break;
        }
    }
    let rows = block_on(a.store.query(
        "SELECT state, last_error FROM mail_outbound WHERE recipient = 'anna@elsewhere.example'",
        &[],
    ))
    .unwrap();
    assert_eq!(Some("bounced"), rows[0].text(0));
    assert!(
        rows[0]
            .text(1)
            .unwrap_or_default()
            .contains("not available yet"),
        "{:?}",
        rows[0].text(1)
    );
}
