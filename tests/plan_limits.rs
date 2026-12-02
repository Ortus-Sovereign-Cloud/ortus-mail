//! A workspace's plan limits mail out: past its messages for today, they
//! wait in the outbox until the next day.

mod common;

use ortus_core::plans::Limits;
use ortus_core::runtime::block_on;
use ortus_mail::send::later_today_or_tomorrow;

const DAY: i64 = 24 * 60 * 60 * 1000;

#[test]
fn mail_out_past_the_plan_waits_for_tomorrow() {
    for (name, instance, _keep) in common::installations() {
        let now = ortus_core::program::now_ms();
        let today = now - now.rem_euclid(DAY);
        // No limit: now.
        assert!(
            block_on(later_today_or_tomorrow(&instance, 1_000)) >= now,
            "{name}"
        );
        instance.set_limits(Limits {
            plan: "free".into(),
            mail_out_per_day: Some(2),
            ..Limits::default()
        });
        assert!(
            block_on(later_today_or_tomorrow(&instance, 2)) < today + DAY,
            "{name}: two fit"
        );
        // One went out today already, one yesterday (not counted).
        for (id, at) in [("ob_a", now), ("ob_b", today - 1)] {
            block_on(instance.store.execute(
                "INSERT INTO mail_outbound (id, user_id, message, recipient, domain, state, attempts, created_at, updated_at) VALUES ($1, 'u', 'm', 'r@x.example', 'x.example', 'sent', 1, $2, $2)",
                &[id.into(), at.into()],
            ))
            .unwrap();
        }
        assert!(
            block_on(later_today_or_tomorrow(&instance, 1)) < today + DAY,
            "{name}: one more fits"
        );
        assert_eq!(
            today + DAY,
            block_on(later_today_or_tomorrow(&instance, 2)),
            "{name}: two more wait for tomorrow"
        );
    }
}

/// The workspace's storage (its plan) counts every message kept: once it
/// is used up, nothing more fits, whatever a person's own quota says.
#[test]
fn nothing_more_fits_once_the_workspace_storage_is_used() {
    use ortus_core::auth::accounts::Role;
    for (name, instance, _keep) in common::installations() {
        ortus_core::instance::testing_auth::signed_in(
            &instance,
            "olena@ministry.example",
            Role::Member,
        );
        let olena = block_on(ortus_core::auth::accounts::by_email(
            instance.store.as_ref(),
            "olena@ministry.example",
        ))
        .unwrap()
        .unwrap()
        .id;
        let inbox = block_on(ortus_mail::store::by_role(
            instance.store.as_ref(),
            &olena,
            "inbox",
        ))
        .unwrap();
        let raw = b"From: a@b.example\r\nSubject: x\r\n\r\nhello\r\n";
        block_on(ortus_mail::store::deliver(
            &instance,
            &olena,
            &inbox.id,
            raw,
            &[],
            None,
            0,
        ))
        .unwrap();
        let kept = block_on(ortus_core::plans::stored_bytes(&instance));
        assert!(kept > 0, "{name}: mail counts");
        assert!(
            block_on(ortus_mail::store::fits_in(&instance, &olena, 1_000_000)).unwrap(),
            "{name}"
        );
        instance.set_limits(Limits {
            plan: "free".into(),
            storage_bytes: Some(kept + 10),
            ..Limits::default()
        });
        assert!(
            block_on(ortus_mail::store::fits_in(&instance, &olena, 10)).unwrap(),
            "{name}"
        );
        assert!(
            !block_on(ortus_mail::store::fits_in(&instance, &olena, 11)).unwrap(),
            "{name}"
        );
    }
}
