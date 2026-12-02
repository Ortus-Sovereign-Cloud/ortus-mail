//! Mail to the outside through a relay (ORTUS_MAIL_RELAY): it leaves
//! through the relay whatever the recipient's domain publishes, and the
//! relay passes it on (here: installation B's own SMTP, standing in).

mod common;

use std::sync::Arc;

use common::dns::Dns;
use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing_auth::signed_in, Instance};
use ortus_core::program::{now_ms, AppWorker};
use ortus_core::runtime::block_on;
use ortus_mail::send::{self, Outgoing};
use ortus_mail::store;

fn user(instance: &Arc<Instance>, email: &str) -> String {
    signed_in(instance, email, Role::Member);
    block_on(ortus_core::auth::accounts::by_email(
        instance.store.as_ref(),
        email,
    ))
    .unwrap()
    .unwrap()
    .id
}

#[test]
fn outside_mail_leaves_through_the_relay() {
    let dns = Dns::start();
    // B stands in for the relay: it takes mail for regional.example.
    let (_, b, _keep_b) = common::installations().remove(0);
    let anna = user(&b, "anna@regional.example");
    block_on(ortus_mail::domains::add(&b, "regional.example")).unwrap();
    let listener = block_on(async { tokio::net::TcpListener::bind("127.0.0.1:0").await }).unwrap();
    let port = listener.local_addr().unwrap().port();
    unsafe {
        std::env::set_var("ORTUS_DNS_SERVERS", dns.addr.to_string());
        std::env::set_var("ORTUS_MAIL_HOSTNAME", "mail.ministry.example");
        std::env::set_var("ORTUS_MAIL_RELAY", format!("127.0.0.1:{port}"));
        std::env::set_var("ORTUS_MAIL_RELAY_TLS", "none");
    }
    let (_stop, mut stop) = tokio::sync::watch::channel(false);
    let server = Arc::clone(&b);
    ortus_core::runtime::io().spawn(async move {
        ortus_mail::smtp::serve(server, listener, &mut stop)
            .await
            .unwrap()
    });
    // regional.example publishes no mail server at all: only the relay
    // can get it there.
    dns.txt("ministry.example", &["v=spf1 ip4:127.0.0.1 -all"]);

    let (_, a, _keep_a) = common::installations().remove(0);
    let olena = user(&a, "olena@ministry.example");
    block_on(ortus_mail::domains::add(&a, "ministry.example")).unwrap();
    let to = vec!["anna@regional.example".to_string()];
    let raw = format!("From: Olena <olena@ministry.example>\r\nTo: anna@regional.example\r\nSubject: through the relay\r\nDate: Fri, 20 Nov 2026 09:00:00 +0000\r\nMessage-ID: <relay-{}@ministry.example>\r\n\r\nHello.\r\n", now_ms()).into_bytes();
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
    let state = block_on(a.store.query(
        "SELECT state FROM mail_outbound WHERE recipient = 'anna@regional.example'",
        &[],
    ))
    .unwrap();
    assert_eq!(Some("sent"), state[0].text(0), "through the relay");
    let inbox = block_on(store::by_role(b.store.as_ref(), &anna, "inbox")).unwrap();
    let got = block_on(store::entries(b.store.as_ref(), &inbox.id, 0, 10)).unwrap();
    assert_eq!("through the relay", got.last().unwrap().subject);
}
