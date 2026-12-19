// test.rs
// Comprehensive Soroban tests covering multi-outcome markets, token staking,
// admin access control, lifecycle guards, dust-free payouts, refunds, events, and TTL.

#![cfg(test)]

use crate::storage::{DataKey, STATUS_CANCELLED, STATUS_OPEN};
use crate::{PredictMeContract, PredictMeContractArgs, PredictMeContractClient};
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token, vec, xdr, Address, Env, IntoVal, String, Symbol, Val, Vec,
};

const MIN_STAKE: i128 = 1_000_000; // 1 token (6 decimals)
const GRACE_PERIOD: u64 = 86_400; // 1 day in seconds
const START_TIME: u64 = 1_700_000_000;
const CLOSE_TIME: u64 = START_TIME + 86_400; // 1 day after start
const INITIAL_MINT: i128 = 100_000_000_000; // 100,000 tokens

struct Fixture<'a> {
    env: Env,
    contract_id: Address,
    client: PredictMeContractClient<'a>,
    token_client: token::Client<'a>,
    admin: Address,
    alice: Address,
    bob: Address,
    carol: Address,
    dave: Address,
}

fn setup<'a>() -> Fixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START_TIME);

    let token_admin = Address::generate(&env);
    let token_sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_id = token_sac.address();
    let token_client = token::Client::new(&env, &token_id);
    let token_admin_client = token::StellarAssetClient::new(&env, &token_id);

    // Distinct admin address (not the deployer / token_admin).
    let admin = Address::generate(&env);
    let contract_id = env.register(
        PredictMeContract,
        PredictMeContractArgs::__constructor(&admin, &token_id, &MIN_STAKE, &GRACE_PERIOD),
    );
    let client = PredictMeContractClient::new(&env, &contract_id);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let carol = Address::generate(&env);
    let dave = Address::generate(&env);

    for user in [&alice, &bob, &carol, &dave] {
        token_admin_client.mint(user, &INITIAL_MINT);
    }

    Fixture {
        env,
        contract_id,
        client,
        token_client,
        admin,
        alice,
        bob,
        carol,
        dave,
    }
}

fn outcomes2(env: &Env) -> Vec<String> {
    vec![
        env,
        String::from_str(env, "YES"),
        String::from_str(env, "NO"),
    ]
}

fn outcomes4(env: &Env) -> Vec<String> {
    vec![
        env,
        String::from_str(env, "Alice"),
        String::from_str(env, "Bob"),
        String::from_str(env, "Carol"),
        String::from_str(env, "Dave"),
    ]
}

fn create_binary(f: &Fixture) -> u32 {
    f.client.create_market(
        &String::from_str(&f.env, "Will X happen?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "general"),
        &outcomes2(&f.env),
        &String::from_str(&f.env, "Official announcement published by deadline"),
    )
}

fn create_four(f: &Fixture) -> u32 {
    f.client.create_market(
        &String::from_str(&f.env, "Who wins?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "election"),
        &outcomes4(&f.env),
        &String::from_str(&f.env, "Certified final election results"),
    )
}

fn has_event(env: &Env, contract_id: &Address, name: &str) -> bool {
    let contract_events = env.events().all().filter_by_contract(contract_id);
    for event in contract_events.events() {
        let xdr::ContractEventBody::V0(v0) = &event.body;
        if let Some(xdr::ScVal::Symbol(sym)) = v0.topics.first() {
            if sym.0.as_slice() == name.as_bytes() {
                return true;
            }
        }
    }
    false
}

fn market_created_has_criteria(env: &Env, contract_id: &Address, expected_criteria: &str) -> bool {
    let contract_events = env.events().all().filter_by_contract(contract_id);
    for event in contract_events.events() {
        let xdr::ContractEventBody::V0(v0) = &event.body;
        if let Some(xdr::ScVal::Symbol(sym)) = v0.topics.first() {
            if sym.0.as_slice() == b"MarketCreated" {
                if let xdr::ScVal::Vec(Some(items)) = &v0.data {
                    // Data tuple: (question, outcomes, end_timestamp, category, resolution_criteria)
                    if let Some(xdr::ScVal::String(s)) = items.get(4) {
                        return s.0.as_slice() == expected_criteria.as_bytes();
                    }
                }
            }
        }
    }
    false
}

// ---------------------------------------------------------------------------
// Constructor & configuration
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_sets_config() {
    let f = setup();
    assert_eq!(f.client.get_admin(), Some(f.admin.clone()));
    assert_eq!(f.client.get_token(), Some(f.token_client.address.clone()));
    assert_eq!(f.client.get_min_stake(), MIN_STAKE);
    assert_eq!(f.client.get_grace_period(), GRACE_PERIOD);
    assert_eq!(f.client.get_market_count(), 0);
}

#[test]
fn test_no_callable_reinitialize_on_existing_contract() {
    let f = setup();
    let attacker = Address::generate(&f.env);
    let fake_token = Address::generate(&f.env);
    let args: Vec<Val> = vec![
        &f.env,
        attacker.into_val(&f.env),
        fake_token.into_val(&f.env),
        1i128.into_val(&f.env),
        0u64.into_val(&f.env),
    ];

    // Legacy `initialize` entrypoint must not exist.
    let init_res = f.env.try_invoke_contract::<(), soroban_sdk::Error>(
        &f.contract_id,
        &Symbol::new(&f.env, "initialize"),
        args.clone(),
    );
    assert!(init_res.is_err());

    // `__constructor` cannot be invoked after deployment.
    let ctor_res = f.env.try_invoke_contract::<(), soroban_sdk::Error>(
        &f.contract_id,
        &Symbol::new(&f.env, "__constructor"),
        args,
    );
    assert!(ctor_res.is_err());

    // Original config remains intact.
    assert_eq!(f.client.get_admin(), Some(f.admin));
    assert_eq!(f.client.get_token(), Some(f.token_client.address));
    assert_eq!(f.client.get_min_stake(), MIN_STAKE);
}

#[test]
#[should_panic(expected = "Minimum stake must be greater than 0")]
fn test_constructor_rejects_zero_min_stake() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let token = Address::generate(&env);
    env.register(
        PredictMeContract,
        PredictMeContractArgs::__constructor(&admin, &token, &0, &GRACE_PERIOD),
    );
}

#[test]
#[should_panic(expected = "Minimum stake must be greater than 0")]
fn test_constructor_rejects_negative_min_stake() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let token = Address::generate(&env);
    env.register(
        PredictMeContract,
        PredictMeContractArgs::__constructor(&admin, &token, &-1, &GRACE_PERIOD),
    );
}

// ---------------------------------------------------------------------------
// Buying across multiple outcomes and users
// ---------------------------------------------------------------------------

#[test]
fn test_buy_multiple_outcomes_and_users() {
    let f = setup();
    let id = create_binary(&f);
    assert_eq!(id, 1);

    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &3_000_000, &f.bob);
    f.client.buy_shares(&id, &0, &2_000_000, &f.carol);

    let m = f.client.get_market(&id).unwrap();
    assert_eq!(m.status, STATUS_OPEN);
    assert_eq!(m.total_pool, 10_000_000);
    assert_eq!(m.pools.get(0).unwrap(), 7_000_000);
    assert_eq!(m.pools.get(1).unwrap(), 3_000_000);
    assert_eq!(
        m.resolution_criteria,
        String::from_str(&f.env, "Official announcement published by deadline")
    );

    assert_eq!(f.client.get_shares(&id, &f.alice, &0), 5_000_000);
    assert_eq!(f.client.get_shares(&id, &f.alice, &1), 0);
    assert_eq!(f.client.get_shares(&id, &f.bob, &1), 3_000_000);
    assert_eq!(f.client.get_shares(&id, &f.carol, &0), 2_000_000);

    let pos_alice = f.client.get_position(&id, &f.alice).unwrap();
    assert_eq!(pos_alice.get(0).unwrap(), 5_000_000);
    assert_eq!(pos_alice.get(1).unwrap(), 0);

    assert_eq!(f.token_client.balance(&f.contract_id), 10_000_000);
    assert_eq!(f.token_client.balance(&f.alice), INITIAL_MINT - 5_000_000);
    assert_eq!(f.token_client.balance(&f.bob), INITIAL_MINT - 3_000_000);
    assert_eq!(f.token_client.balance(&f.carol), INITIAL_MINT - 2_000_000);
}

#[test]
#[should_panic(expected = "Stake below minimum")]
fn test_reject_below_min_stake() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &(MIN_STAKE - 1), &f.alice);
}

#[test]
#[should_panic(expected = "Amount must be greater than 0")]
fn test_reject_zero_stake() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &0, &f.alice);
}

#[test]
#[should_panic(expected = "Invalid outcome index")]
fn test_reject_buy_invalid_index() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &2, &5_000_000, &f.alice);
}

#[test]
#[should_panic(expected = "Market has closed")]
fn test_reject_buy_at_or_after_close_time() {
    let f = setup();
    let id = create_binary(&f);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
}

// ---------------------------------------------------------------------------
// Market creation validation (resolution criteria, outcomes cap, close time)
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "Resolution criteria must not be empty")]
fn test_reject_empty_resolution_criteria() {
    let f = setup();
    f.client.create_market(
        &String::from_str(&f.env, "Q?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &outcomes2(&f.env),
        &String::from_str(&f.env, ""),
    );
}

#[test]
#[should_panic(expected = "Question must not be empty")]
fn test_reject_empty_question() {
    let f = setup();
    f.client.create_market(
        &String::from_str(&f.env, ""),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &outcomes2(&f.env),
        &String::from_str(&f.env, "criteria"),
    );
}

#[test]
#[should_panic(expected = "Close time must be in the future")]
fn test_reject_past_close_time() {
    let f = setup();
    f.client.create_market(
        &String::from_str(&f.env, "Q?"),
        &START_TIME,
        &String::from_str(&f.env, "g"),
        &outcomes2(&f.env),
        &String::from_str(&f.env, "criteria"),
    );
}

#[test]
#[should_panic(expected = "At least 2 outcomes required")]
fn test_reject_single_outcome() {
    let f = setup();
    f.client.create_market(
        &String::from_str(&f.env, "Q?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &vec![&f.env, String::from_str(&f.env, "Only")],
        &String::from_str(&f.env, "criteria"),
    );
}

#[test]
fn test_accept_max_32_outcomes() {
    let f = setup();
    let mut outcomes = Vec::new(&f.env);
    for _ in 0..32 {
        outcomes.push_back(String::from_str(&f.env, "opt"));
    }
    let id = f.client.create_market(
        &String::from_str(&f.env, "32-way?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &outcomes,
        &String::from_str(&f.env, "criteria"),
    );
    assert_eq!(f.client.get_outcomes(&id).unwrap().len(), 32);
}

#[test]
#[should_panic(expected = "Too many outcomes")]
fn test_reject_33_outcomes() {
    let f = setup();
    let mut outcomes = Vec::new(&f.env);
    for _ in 0..33 {
        outcomes.push_back(String::from_str(&f.env, "opt"));
    }
    f.client.create_market(
        &String::from_str(&f.env, "33-way?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &outcomes,
        &String::from_str(&f.env, "criteria"),
    );
}

#[test]
#[should_panic(expected = "Outcome label must not be empty")]
fn test_reject_empty_label() {
    let f = setup();
    f.client.create_market(
        &String::from_str(&f.env, "Q?"),
        &CLOSE_TIME,
        &String::from_str(&f.env, "g"),
        &vec![
            &f.env,
            String::from_str(&f.env, "A"),
            String::from_str(&f.env, ""),
        ],
        &String::from_str(&f.env, "criteria"),
    );
}

// ---------------------------------------------------------------------------
// Admin access control (real auth checks without mock_all_auths)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_reject_non_admin_create() {
    let env = Env::default();
    let token_admin = Address::generate(&env);
    let token_sac = env.register_stellar_asset_contract_v2(token_admin);
    let admin = Address::generate(&env);
    let intruder = Address::generate(&env);
    let contract_id = env.register(
        PredictMeContract,
        PredictMeContractArgs::__constructor(&admin, &token_sac.address(), &MIN_STAKE, &GRACE_PERIOD),
    );
    let client = PredictMeContractClient::new(&env, &contract_id);

    let q = String::from_str(&env, "Q?");
    let cat = String::from_str(&env, "g");
    let outs = outcomes2(&env);
    let crit = String::from_str(&env, "criteria");

    env.mock_auths(&[MockAuth {
        address: &intruder,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "create_market",
            args: (&q, CLOSE_TIME, &cat, &outs, &crit).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.create_market(&q, &CLOSE_TIME, &cat, &outs, &crit);
}

#[test]
#[should_panic]
fn test_reject_non_admin_resolve() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.env.ledger().set_timestamp(CLOSE_TIME);

    // Replace mock_all_auths with only intruder auth.
    f.env.mock_auths(&[MockAuth {
        address: &f.alice,
        invoke: &MockAuthInvoke {
            contract: &f.contract_id,
            fn_name: "resolve_market",
            args: (id, 0u32).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);

    f.client.resolve_market(&id, &0);
}

#[test]
#[should_panic]
fn test_reject_non_admin_cancel() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);

    // Replace mock_all_auths with only intruder auth.
    f.env.mock_auths(&[MockAuth {
        address: &f.alice,
        invoke: &MockAuthInvoke {
            contract: &f.contract_id,
            fn_name: "cancel_market",
            args: (id,).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);

    f.client.cancel_market(&id);
}

// ---------------------------------------------------------------------------
// Resolution guards
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "Resolution too early")]
fn test_reject_resolve_before_close() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.env.ledger().set_timestamp(CLOSE_TIME - 1);
    f.client.resolve_market(&id, &0);
}

#[test]
#[should_panic(expected = "Market is already finalised")]
fn test_reject_resolve_twice() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &3_000_000, &f.bob);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &0);
    f.client.resolve_market(&id, &1);
}

#[test]
#[should_panic(expected = "Invalid outcome index")]
fn test_reject_resolve_invalid_index() {
    let f = setup();
    let id = create_binary(&f);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &7);
}

#[test]
#[should_panic(expected = "Market is not open for trading")]
fn test_reject_buy_after_resolve() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &0);
    f.env.ledger().set_timestamp(CLOSE_TIME - 1);
    f.client.buy_shares(&id, &0, &5_000_000, &f.bob);
}

// ---------------------------------------------------------------------------
// Claim edge cases
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "Market is not resolved yet")]
fn test_reject_claim_before_resolve() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.claim_winnings(&id, &f.alice);
}

#[test]
#[should_panic(expected = "No winning shares to claim")]
fn test_reject_loser_claim() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &3_000_000, &f.bob);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &0);
    f.client.claim_winnings(&id, &f.bob);
}

#[test]
#[should_panic(expected = "No winning shares to claim")]
fn test_reject_double_claim() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &3_000_000, &f.bob);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &0);
    f.client.claim_winnings(&id, &f.alice);
    f.client.claim_winnings(&id, &f.alice);
}

// ---------------------------------------------------------------------------
// Exact remainder bookkeeping — payouts sum to total pool with zero dust
// ---------------------------------------------------------------------------

#[test]
fn test_payouts_exact_no_dust_varied_stakes() {
    // Classic indivisible cases (e.g. 3 winners splitting a prime/odd pool)
    let cases: &[(i128, i128, i128, i128)] = &[
        (1_000_000, 1_000_000, 1_000_000, 1_000_001),
        (1_111_111, 2_222_222, 3_333_333, 7_777_777),
        (1_000_003, 1_000_007, 1_000_011, 5_000_019),
        (1_234_567, 9_876_543, 3_141_592, 2_718_281),
        (1_000_000, 1_000_000, 1_000_000, 1_000_000),
        (5_555_555, 1_000_001, 4_444_447, 13_333_331),
        (10_000_000, 17_000_003, 29_000_009, 41_000_013),
        (1_000_001, 2_000_003, 4_000_007, 8_000_009),
    ];

    for (idx, &(s1, s2, s3, s_loser)) in cases.iter().enumerate() {
        let f = setup();
        let id = create_binary(&f);

        f.client.buy_shares(&id, &0, &s1, &f.alice);
        f.client.buy_shares(&id, &0, &s2, &f.bob);
        f.client.buy_shares(&id, &0, &s3, &f.carol);
        f.client.buy_shares(&id, &1, &s_loser, &f.dave);

        let total_pool = s1 + s2 + s3 + s_loser;
        assert_eq!(f.token_client.balance(&f.contract_id), total_pool);

        f.env.ledger().set_timestamp(CLOSE_TIME);
        f.client.resolve_market(&id, &0);

        let p1 = f.client.claim_winnings(&id, &f.alice);
        let p2 = f.client.claim_winnings(&id, &f.bob);
        let p3 = f.client.claim_winnings(&id, &f.carol);

        assert_eq!(
            p1 + p2 + p3,
            total_pool,
            "case {idx}: payouts must equal total pool exactly"
        );
        assert_eq!(
            f.token_client.balance(&f.contract_id),
            0,
            "case {idx}: zero dust left in contract"
        );
        let m = f.client.get_market(&id).unwrap();
        assert_eq!(m.remaining_pool, 0);
        assert_eq!(m.remaining_winning_shares, 0);
    }
}

// ---------------------------------------------------------------------------
// Unbacked winning outcome → automatic cancel + refund once
// ---------------------------------------------------------------------------

#[test]
fn test_resolve_unbacked_outcome_cancels_and_refunds_once() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &0, &3_000_000, &f.bob);
    // Outcome 1 (NO) has 0 stake.
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &1);

    let m = f.client.get_market(&id).unwrap();
    assert_eq!(m.status, STATUS_CANCELLED);

    assert_eq!(f.client.refund(&id, &f.alice), 5_000_000);
    assert_eq!(f.client.refund(&id, &f.bob), 3_000_000);
    assert_eq!(f.token_client.balance(&f.alice), INITIAL_MINT);
    assert_eq!(f.token_client.balance(&f.bob), INITIAL_MINT);
    assert_eq!(f.token_client.balance(&f.contract_id), 0);
}

#[test]
#[should_panic(expected = "Nothing to refund")]
fn test_reject_double_refund() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &1); // unbacked -> cancelled

    f.client.refund(&id, &f.alice);
    f.client.refund(&id, &f.alice);
}

#[test]
fn test_admin_cancel_refunds_across_all_outcomes() {
    let f = setup();
    let id = create_four(&f);
    f.client.buy_shares(&id, &0, &2_000_000, &f.alice);
    f.client.buy_shares(&id, &2, &3_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &4_000_000, &f.bob);

    f.client.cancel_market(&id);
    assert_eq!(f.client.get_market(&id).unwrap().status, STATUS_CANCELLED);

    assert_eq!(f.client.refund(&id, &f.alice), 5_000_000);
    assert_eq!(f.client.refund(&id, &f.bob), 4_000_000);
    assert_eq!(f.token_client.balance(&f.alice), INITIAL_MINT);
    assert_eq!(f.token_client.balance(&f.bob), INITIAL_MINT);
    assert_eq!(f.token_client.balance(&f.contract_id), 0);
}

// ---------------------------------------------------------------------------
// cancel_unresolved grace period
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "Grace period not expired")]
fn test_cancel_unresolved_fails_before_grace_period() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    // Exactly at close + grace_period is still not strictly past it.
    f.env.ledger().set_timestamp(CLOSE_TIME + GRACE_PERIOD);
    f.client.cancel_unresolved(&id);
}

#[test]
fn test_cancel_unresolved_works_after_grace_period_and_refunds() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &7_000_000, &f.bob);

    f.env.ledger().set_timestamp(CLOSE_TIME + GRACE_PERIOD + 1);
    // Callable by anyone without admin auth.
    f.env.mock_auths(&[]);
    f.client.cancel_unresolved(&id);
    assert_eq!(f.client.get_market(&id).unwrap().status, STATUS_CANCELLED);

    f.env.mock_all_auths();
    assert_eq!(f.client.refund(&id, &f.alice), 5_000_000);
    assert_eq!(f.client.refund(&id, &f.bob), 7_000_000);
    assert_eq!(f.token_client.balance(&f.contract_id), 0);
}

// ---------------------------------------------------------------------------
// Full flows: 2-outcome and 4-outcome
// ---------------------------------------------------------------------------

#[test]
fn test_full_flow_2_outcomes() {
    let f = setup();
    let id = create_binary(&f);

    f.client.buy_shares(&id, &0, &40_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &60_000_000, &f.bob);
    f.client.buy_shares(&id, &0, &20_000_000, &f.carol);
    // pools: YES=60, NO=60, total=120

    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &0); // YES wins
    assert_eq!(f.client.get_market(&id).unwrap().status, 1);

    let alice_payout = f.client.claim_winnings(&id, &f.alice);
    let carol_payout = f.client.claim_winnings(&id, &f.carol);
    assert_eq!(alice_payout, 80_000_000);
    assert_eq!(carol_payout, 40_000_000);
    assert_eq!(f.token_client.balance(&f.alice), INITIAL_MINT + 40_000_000);
    assert_eq!(f.token_client.balance(&f.bob), INITIAL_MINT - 60_000_000);
    assert_eq!(f.token_client.balance(&f.carol), INITIAL_MINT + 20_000_000);
    assert_eq!(f.token_client.balance(&f.contract_id), 0);
}

#[test]
fn test_full_flow_4_outcomes() {
    let f = setup();
    let id = create_four(&f);

    assert_eq!(f.client.get_outcomes(&id).unwrap().len(), 4);

    f.client.buy_shares(&id, &0, &10_000_000, &f.alice);
    f.client.buy_shares(&id, &1, &20_000_000, &f.bob);
    f.client.buy_shares(&id, &1, &30_000_000, &f.carol);
    f.client.buy_shares(&id, &3, &40_000_000, &f.dave);
    // pools: [10, 50, 0, 40], total=100

    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id, &1); // Bob/outcome 1 wins
    assert_eq!(f.client.get_market(&id).unwrap().status, 2);

    let bob_payout = f.client.claim_winnings(&id, &f.bob);
    let carol_payout = f.client.claim_winnings(&id, &f.carol);
    assert_eq!(bob_payout, 40_000_000);
    assert_eq!(carol_payout, 60_000_000);
    assert_eq!(f.token_client.balance(&f.alice), INITIAL_MINT - 10_000_000);
    assert_eq!(f.token_client.balance(&f.bob), INITIAL_MINT + 20_000_000);
    assert_eq!(f.token_client.balance(&f.carol), INITIAL_MINT + 30_000_000);
    assert_eq!(f.token_client.balance(&f.dave), INITIAL_MINT - 40_000_000);
    assert_eq!(f.token_client.balance(&f.contract_id), 0);
}

// ---------------------------------------------------------------------------
// Events verification
// ---------------------------------------------------------------------------

#[test]
fn test_events_emitted_for_all_state_changes() {
    let f = setup();

    // Resolved market flow
    let id1 = create_binary(&f);
    assert!(has_event(&f.env, &f.contract_id, "MarketCreated"));
    assert!(market_created_has_criteria(
        &f.env,
        &f.contract_id,
        "Official announcement published by deadline"
    ));

    f.client.buy_shares(&id1, &0, &5_000_000, &f.alice);
    assert!(has_event(&f.env, &f.contract_id, "SharesBought"));

    f.env.ledger().set_timestamp(CLOSE_TIME);
    f.client.resolve_market(&id1, &0);
    assert!(has_event(&f.env, &f.contract_id, "MarketResolved"));

    f.client.claim_winnings(&id1, &f.alice);
    assert!(has_event(&f.env, &f.contract_id, "WinningsClaimed"));

    // Cancelled market flow
    f.env.ledger().set_timestamp(START_TIME);
    let id2 = create_binary(&f);
    f.client.buy_shares(&id2, &0, &5_000_000, &f.alice);
    f.client.cancel_market(&id2);
    assert!(has_event(&f.env, &f.contract_id, "MarketCancelled"));

    f.client.refund(&id2, &f.alice);
    assert!(has_event(&f.env, &f.contract_id, "Refunded"));
}

// ---------------------------------------------------------------------------
// TTL extension verification
// ---------------------------------------------------------------------------

#[test]
fn test_storage_ttl_extended_for_market_and_positions() {
    let f = setup();
    let id = create_binary(&f);
    f.client.buy_shares(&id, &0, &5_000_000, &f.alice);

    f.env.as_contract(&f.contract_id, || {
        let market_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Market(id));
        let shares_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Shares(id, f.alice.clone(), 0));
        assert!(market_ttl >= crate::storage::PERSISTENT_TTL_THRESHOLD);
        assert!(shares_ttl >= crate::storage::PERSISTENT_TTL_THRESHOLD);
    });
}
