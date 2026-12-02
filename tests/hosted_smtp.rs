//! Hosted Ortus: one SMTP listener for every workspace. A message goes to
//! the workspace its first recipient's domain names; a recipient in
//! another workspace is told to come again separately; a domain that
//! names no workspace is not relayed.

mod common;

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::Arc;

use common::dns::Dns;
use ortus_core::auth::accounts::Role;
use ortus_core::config::Config;
use ortus_core::hosted::{Settings, Workspaces};
use ortus_core::instance::{testing_auth::signed_in, Instance};
use ortus_core::runtime::block_on;
use ortus_mail::store;

struct Client {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
    greeting: String,
}

impl Client {
    fn connect(port: u16) -> Self {
        let stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(20)))
            .unwrap();
        let mut client = Self {
            reader: BufReader::new(stream.try_clone().unwrap()),
            writer: stream,
            greeting: String::new(),
        };
        client.greeting = client.reply();
        client
    }

    fn reply(&mut self) -> String {
        loop {
            let mut line = String::new();
            self.reader.read_line(&mut line).unwrap();
            if line.len() < 4 || line.as_bytes()[3] == b' ' {
                return line.trim_end().to_string();
            }
        }
    }

    fn send(&mut self, line: &str) -> String {
        self.writer
            .write_all(format!("{line}\r\n").as_bytes())
            .unwrap();
        self.reply()
    }

    fn data(&mut self, message: &str) -> String {
        assert!(self.send("DATA").starts_with("354"));
        self.writer.write_all(message.as_bytes()).unwrap();
        self.send(".")
    }
}

fn message(to: &str, subject: &str) -> String {
    format!("From: Maria Peters <maria@mail.example>\r\nTo: {to}\r\nSubject: {subject}\r\nMessage-ID: <{subject}-{}@mail.example>\r\nDate: Thu, 19 Nov 2026 08:05:00 +0000\r\n\r\nThe gauge passed 4.2 m.\r\n", ortus_core::program::now_ms())
}

fn inbox_count(instance: &Arc<Instance>, email: &str) -> usize {
    let user = block_on(ortus_core::auth::accounts::by_email(
        instance.store.as_ref(),
        email,
    ))
    .unwrap()
    .unwrap()
    .id;
    let inbox = block_on(store::by_role(instance.store.as_ref(), &user, "inbox")).unwrap();
    block_on(store::entries(instance.store.as_ref(), &inbox.id, 0, 100))
        .unwrap()
        .len()
}

#[test]
fn one_listener_delivers_each_message_into_its_own_workspace() {
    let dns = Dns::start();
    unsafe {
        std::env::set_var("ORTUS_DNS_SERVERS", dns.addr.to_string());
    }
    dns.txt("mail.example", &["v=spf1 ip4:127.0.0.1 -all"]);

    let root = std::env::temp_dir().join(format!(
        "ortus-mail-hosted-{}",
        ortus_core::auth::random_hex(6)
    ));
    let dir = root.to_string_lossy().to_string();
    let base = Config::load(None, &|name| match name {
        "ORTUS_DATA_DIR" => Some(dir.clone()),
        "ORTUS_APPS_OFF" => Some("none".into()),
        _ => None,
    })
    .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let workspaces = block_on(Workspaces::new(base, settings, ortus_mail::apps())).unwrap();
    let (_, alpha) = block_on(workspaces.create("alpha", 0)).unwrap();
    let (_, beta) = block_on(workspaces.create("beta", 0)).unwrap();
    for (instance, domain) in [(&alpha, "alpha.ortus.test"), (&beta, "beta.ortus.test")] {
        signed_in(instance, &format!("olena@{domain}"), Role::Member);
        // As a new hosted workspace is set up: mail takes its domain.
        let mail = instance.app("mail").unwrap();
        block_on(mail.workspace_created(instance, domain)).unwrap();
        assert!(block_on(store::is_our_domain(instance.store.as_ref(), domain)).unwrap());
    }

    let listener = block_on(async { tokio::net::TcpListener::bind("127.0.0.1:0").await }).unwrap();
    let port = listener.local_addr().unwrap().port();
    let (_stop_tx, mut stop) = tokio::sync::watch::channel(false);
    let finder: Arc<dyn ortus_core::app::Finder> = Arc::clone(&workspaces) as _;
    ortus_core::runtime::io().spawn(async move {
        ortus_mail::smtp::serve_target(
            ortus_mail::smtp::Target::Many(finder),
            listener,
            &mut stop,
            ortus_mail::smtp::Mode::Receive,
        )
        .await
        .unwrap();
    });

    let mut c = Client::connect(port);
    assert!(
        c.greeting.starts_with("220 mx.ortus.test "),
        "{}",
        c.greeting
    );
    assert!(c.send("EHLO mail.example").starts_with("250 "));

    // To alpha; beta's person in the same message is asked to come again.
    assert!(c.send("MAIL FROM:<maria@mail.example>").starts_with("250"));
    assert!(
        c.send("RCPT TO:<someone@gamma.ortus.test>")
            .starts_with("550 5.7.1"),
        "no such workspace"
    );
    assert!(
        c.send("RCPT TO:<someone@other.example>")
            .starts_with("550 5.7.1"),
        "no relaying"
    );
    assert!(c
        .send("RCPT TO:<Olena@Alpha.Ortus.Test>")
        .starts_with("250"));
    let r = c.send("RCPT TO:<olena@beta.ortus.test>");
    assert!(r.starts_with("452 4.5.3"), "{r}");
    assert!(c
        .send("RCPT TO:<nobody@alpha.ortus.test>")
        .starts_with("550 5.1.1"));
    let r = c.data(&message("olena@alpha.ortus.test", "first"));
    assert!(r.starts_with("250"), "{r}");
    assert_eq!(1, inbox_count(&alpha, "olena@alpha.ortus.test"));
    assert_eq!(0, inbox_count(&beta, "olena@beta.ortus.test"));

    // The next message on the same connection may be for beta.
    assert!(c.send("MAIL FROM:<maria@mail.example>").starts_with("250"));
    assert!(c.send("RCPT TO:<olena@beta.ortus.test>").starts_with("250"));
    let r = c.data(&message("olena@beta.ortus.test", "second"));
    assert!(r.starts_with("250"), "{r}");
    assert_eq!(1, inbox_count(&alpha, "olena@alpha.ortus.test"));
    assert_eq!(1, inbox_count(&beta, "olena@beta.ortus.test"));
    assert!(c.send("QUIT").starts_with("221"));
    std::fs::remove_dir_all(&root).ok();
}
