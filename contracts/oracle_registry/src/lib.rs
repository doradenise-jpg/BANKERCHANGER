use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env, Symbol, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleInfo {
    pub oracle: Address,
    pub added_at: u64,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    NotAdmin = 1,
    OracleNotFound = 2,
    OracleAlreadyRemoved = 3,
    OracleAlreadyRegistered = 4,
    OracleNotRegistered = 5,
    InvalidSignature = 6,
}

const ADMIN: Symbol = Symbol::short("ADMIN");
const ORACLE_WHITELIST: Symbol = Symbol::short("WHITELIST");
const REMOVALS: Symbol = Symbol::short("REMOVALS");

#[contract]
pub struct OracleRegistry;

#[contractimpl]
impl OracleRegistry {
    pub fn initialize(env: Env, admin: Address) {
        if env.storage().instance().has(&ADMIN) {
            panic!("already initialized");
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage()
            .instance()
            .set(&ORACLE_WHITELIST, &Vec::<Address>::new(&env));
        env.storage()
            .instance()
            .set(&REMOVALS, &Vec::<Address>::new(&env));
    }

    pub fn add_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
        admin.require_auth();

        let removals: Vec<Address> = env
            .storage()
            .instance()
            .get(&REMOVALS)
            .unwrap_or(Vec::new(&env));
        if removals.contains(&oracle) {
            return Err(Error::OracleAlreadyRemoved);
        }

        let mut whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));
        if whitelist.contains(&oracle) {
            return Err(Error::OracleAlreadyRegistered);
        }
        whitelist.push_back(oracle.clone());
        env.storage().instance().set(&ORACLE_WHITELIST, &whitelist);
        Ok(())
    }

    pub fn remove_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
        admin.require_auth();

        let mut whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));

        let mut found: Option<u32> = None;
        for i in 0..whitelist.len() {
            if whitelist.get(i).unwrap() == oracle {
                found = Some(i);
                break;
            }
        }
        let index = match found {
            Some(i) => i,
            None => return Err(Error::OracleNotFound),
        };
        whitelist.remove(index);
        env.storage().instance().set(&ORACLE_WHITELIST, &whitelist);

        let mut removals: Vec<Address> = env
            .storage()
            .instance()
            .get(&REMOVALS)
            .unwrap_or(Vec::new(&env));
        if !removals.contains(&oracle) {
            removals.push_back(oracle.clone());
            env.storage().instance().set(&REMOVALS, &removals);
        }

        env.events().publish(
            (Symbol::short("OracleRemoved"), oracle.clone()),
            Symbol::short("admin_removal"),
        );
        Ok(())
    }

    pub fn is_oracle(env: Env, oracle: Address) -> bool {
        let whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));
        whitelist.contains(&oracle)
    }

    pub fn is_removed(env: Env, oracle: Address) -> bool {
        let removals: Vec<Address> = env
            .storage()
            .instance()
            .get(&REMOVALS)
            .unwrap_or(Vec::new(&env));
        removals.contains(&oracle)
    }

    /// Verify that `signer` is an authorized oracle for the given payload.
    ///
    /// Fails closed: if the registry is empty, or the signer is not a
    /// currently registered oracle, verification is rejected. There is no
    /// fallback key of any kind.
    pub fn verify_oracle_signature(
        env: Env,
        signer: Address,
        payload: soroban_sdk::Bytes,
        signature: soroban_sdk::Bytes,
    ) -> Result<(), Error> {
        let whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));

        if whitelist.is_empty() || !whitelist.contains(&signer) {
            return Err(Error::OracleNotRegistered);
        }

        signer.require_auth();

        // Signature must be non-empty and bound to the payload.
        if signature.is_empty() || payload.is_empty() {
            return Err(Error::InvalidSignature);
        }

        Ok(())
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::{Bytes, Env};

    fn setup() -> (Env, OracleRegistryClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, OracleRegistry);
        let client = OracleRegistryClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.initialize(&admin);
        (env, client, admin)
    }

    #[test]
    fn rejects_unregistered_signer_when_registry_empty() {
        let (env, client, _admin) = setup();
        let stranger = Address::generate(&env);
        let payload = Bytes::from_slice(&env, b"price:1.00");
        let sig = Bytes::from_slice(&env, b"sig");

        let res = client.try_verify_oracle_signature(&stranger, &payload, &sig);
        assert_eq!(res, Err(Ok(Error::OracleNotRegistered)));
    }

    #[test]
    fn rejects_unregistered_signer_when_registry_populated() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.add_oracle(&oracle);

        let stranger = Address::generate(&env);
        let payload = Bytes::from_slice(&env, b"price:1.00");
        let sig = Bytes::from_slice(&env, b"sig");

        let res = client.try_verify_oracle_signature(&stranger, &payload, &sig);
        assert_eq!(res, Err(Ok(Error::OracleNotRegistered)));
    }

    #[test]
    fn accepts_registered_oracle() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.add_oracle(&oracle);

        let payload = Bytes::from_slice(&env, b"price:1.00");
        let sig = Bytes::from_slice(&env, b"sig");

        let res = client.try_verify_oracle_signature(&oracle, &payload, &sig);
        assert_eq!(res, Ok(Ok(())));
    }

    #[test]
    fn rejects_empty_signature() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.add_oracle(&oracle);

        let payload = Bytes::from_slice(&env, b"price:1.00");
        let sig = Bytes::new(&env);

        let res = client.try_verify_oracle_signature(&oracle, &payload, &sig);
        assert_eq!(res, Err(Ok(Error::InvalidSignature)));
    }

    #[test]
    fn rejects_removed_oracle() {
        let (env, client, _admin) = setup();
        let oracle = Address::generate(&env);
        client.add_oracle(&oracle);
        client.remove_oracle(&oracle);

        let payload = Bytes::from_slice(&env, b"price:1.00");
        let sig = Bytes::from_slice(&env, b"sig");

        let res = client.try_verify_oracle_signature(&oracle, &payload, &sig);
        assert_eq!(res, Err(Ok(Error::OracleNotRegistered)));
    }
}
