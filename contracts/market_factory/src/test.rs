use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env, Vec};

#[test]
fn test_initialize_populates_storage() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracle_a = Address::generate(&env);
    let oracle_b = Address::generate(&env);
    let mut oracles = Vec::new(&env);
    oracles.push_back(oracle_a.clone());
    oracles.push_back(oracle_b.clone());

    client.initialize(&admin, &oracles, &250u32);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_oracles(), oracles);
    assert_eq!(client.get_default_fee_bps(), 250u32);
    assert_eq!(client.is_paused(), false);
    assert_eq!(client.get_state(), FactoryState::Active);
}

#[test]
fn test_initialize_empty_oracles() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);

    client.initialize(&admin, &oracles, &100u32);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_oracles().len(), 0);
    assert_eq!(client.get_default_fee_bps(), 100u32);
    assert_eq!(client.is_paused(), false);
}

#[test]
fn test_initialize_twice_fails() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);

    client.initialize(&admin, &oracles, &100u32);

    let result = client.try_initialize(&admin, &oracles, &100u32);
    assert_eq!(result, Err(Ok(FactoryError::AlreadyInitialized)));
}

#[test]
fn test_max_bets_per_user_per_market_getter_setter() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    // Default value is returned before any explicit set.
    let default_limit = client.get_max_bets_per_user_per_market();
    assert!(default_limit > 0);

    client.set_max_bets_per_user_per_market(&5u32);
    assert_eq!(client.get_max_bets_per_user_per_market(), 5u32);
}

#[test]
fn test_set_max_bets_per_user_per_market_requires_admin() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let stranger = Address::generate(&env);
    let result = client
        .mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &stranger,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "set_max_bets_per_user_per_market",
                args: (3u32,).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_set_max_bets_per_user_per_market(&3u32);
    assert!(result.is_err());
}

#[test]
fn test_set_max_bets_per_user_per_market_rejects_zero() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let result = client.try_set_max_bets_per_user_per_market(&0u32);
    assert!(result.is_err());
}

#[test]
fn test_min_bet_amount_getter_setter() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    assert_eq!(client.get_min_bet_amount(), 0i128);

    client.set_min_bet_amount(&1_000i128);
    assert_eq!(client.get_min_bet_amount(), 1_000i128);
}

#[test]
fn test_set_min_bet_amount_requires_admin() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let stranger = Address::generate(&env);
    let result = client
        .mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &stranger,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "set_min_bet_amount",
                args: (500i128,).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_set_min_bet_amount(&500i128);
    assert!(result.is_err());
}

#[test]
fn test_set_min_bet_amount_rejects_negative() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let result = client.try_set_min_bet_amount(&-1i128);
    assert!(result.is_err());
}

#[test]
fn test_register_oracle_batch_success() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let mut batch = Vec::new(&env);
    for _ in 0..10 {
        batch.push_back(Address::generate(&env));
    }

    client.register_oracle(&batch);

    let registered = client.get_oracles();
    assert_eq!(registered.len(), 10);
    for oracle in batch.iter() {
        assert!(registered.contains(&oracle));
    }
}

#[test]
fn test_register_oracle_rejects_empty_batch() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let empty: Vec<Address> = Vec::new(&env);
    let result = client.try_register_oracle(&empty);
    assert!(result.is_err());
    assert_eq!(client.get_oracles().len(), 0);
}

#[test]
fn test_register_oracle_rejects_more_than_ten() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let mut batch = Vec::new(&env);
    for _ in 0..11 {
        batch.push_back(Address::generate(&env));
    }

    let result = client.try_register_oracle(&batch);
    assert!(result.is_err());
    assert_eq!(client.get_oracles().len(), 0);
}

#[test]
fn test_register_oracle_handles_duplicates() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let existing = Address::generate(&env);
    let mut oracles = Vec::new(&env);
    oracles.push_back(existing.clone());
    client.initialize(&admin, &oracles, &100u32);

    let fresh = Address::generate(&env);
    let mut batch = Vec::new(&env);
    batch.push_back(existing.clone());
    batch.push_back(fresh.clone());
    batch.push_back(existing.clone());

    client.register_oracle(&batch);

    let registered = client.get_oracles();
    // Existing oracle is not duplicated; the new one is added once.
    assert_eq!(registered.len(), 2);
    assert!(registered.contains(&existing));
    assert!(registered.contains(&fresh));
}

#[test]
fn test_register_oracle_requires_admin() {
    let env = Env::default();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let stranger = Address::generate(&env);
    let mut batch = Vec::new(&env);
    batch.push_back(Address::generate(&env));

    let result = client
        .mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &stranger,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &contract_id,
                fn_name: "register_oracle",
                args: (batch.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_register_oracle(&batch);
    assert!(result.is_err());
}

#[test]
fn test_create_market_emits_market_created_event() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, MarketFactory);
    let client = MarketFactoryClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let oracles: Vec<Address> = Vec::new(&env);
    client.initialize(&admin, &oracles, &100u32);

    let creator = Address::generate(&env);
    let market_id = client.create_market(
        &creator,
        &String::from_str(&env, "Will it rain tomorrow?"),
        &1_000i128,
        &0u64,
    );

    let events = env.events().all();
    let mut found = false;
    for event in events.iter() {
        let topics = event.1;
        if topics.len() >= 2 {
            let first: Symbol = topics.get(0).unwrap().into_val(&env);
            if first == Symbol::new(&env, "market_created") {
                found = true;
                break;
            }
        }
    }
    assert!(found, "expected market_created event to be emitted");
    assert!(market_id > 0);
}
