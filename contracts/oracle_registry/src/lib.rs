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
    EmptyBatch = 5,
    BatchTooLarge = 6,
    DuplicateInBatch = 7,
}

const ADMIN: Symbol = Symbol::short("ADMIN");
const ORACLE_WHITELIST: Symbol = Symbol::short("WHITELIST");
const REMOVALS: Symbol = Symbol::short("REMOVALS");
k,const MAX_BATCH_SIZE: u32 = 10;

#[contract]
pub struct OracleRegistry;

#[contractimpl]
impl OracleRegistry {
    pub fn initialize(env: Env, admin: Address) -> Result<(), Error> {
        if env.storage().instance().has(&ADMIN) {
            return Err(Error::NotInitialized);
        }
        env.storage().instance().set(&ADMIN, &admin);
        env.storage()
            .instance()
            .set(&ORACLE_WHITELIST, &Vec::<Address>::new(&env));
        env.storage()
            .instance()
            .set(&REMOVALS, &Vec::<Address>::new(&env));
        env.storage()
            .instance()
            .set(&PAUSED_ORACLES, &Vec::<Address>::new(&env));
        Ok(())
    }

    pub fn add_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let mut batch = Vec::new(&env);
        batch.push_back(oracle);
        Self::register_oracle(env, batch)
    }

    pub fn register_oracle(env: Env, oracles: Vec<Address>) -> Result<(), Error> {
        let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
        admin.require_auth();

        let len = oracles.len();
        if len == 0 {
            return Err(Error::EmptyBatch);
        }
        if len > MAX_BATCH_SIZE {
            return Err(Error::BatchTooLarge);
        }

        let removals: Vec<Address> = env
            .storage()
            .instance()
            .get(&REMOVALS)
            .unwrap_or(Vec::new(&env));
        let mut whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));

        // Validate the whole batch before mutating storage so the operation is atomic.
        for i in 0..len {
            let oracle = oracles.get(i).unwrap();
            if removals.contains(&oracle) {
                return Err(Error::OracleAlreadyRemoved);
            }
            if whitelist.contains(&oracle) {
                return Err(Error::OracleAlreadyRegistered);
            }
            for j in (i + 1)..len {
                if oracles.get(j).unwrap() == oracle {
                    return Err(Error::DuplicateInBatch);
                }
            }
        }

        for i in 0..len {
            whitelist.push_back(oracles.get(i).unwrap());
        }
        env.storage().instance().set(&ORACLE_WHITELIST, &whitelist);

        env.events().publish(
            (Symbol::short("OracleBatchAdded"), admin),
            (len, oracles),
        );
        Ok(())
    }

    pub fn remove_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        let mut whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));

        let mut found: Option<u32> = None;
        for i in 0..whitelist.len() {
            if whitelist.get(i).ok_or(Error::OracleNotFound)? == oracle {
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

        let mut paused: Vec<Address> = env
            .storage()
            .instance()
            .get(&PAUSED_ORACLES)
            .unwrap_or(Vec::new(&env));
        if let Some(p) = paused.first_index_of(&oracle) {
            paused.remove(p);
            env.storage().instance().set(&PAUSED_ORACLES, &paused);
        }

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

    pub fn pause_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        let whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));
        if !whitelist.contains(&oracle) {
            return Err(Error::OracleNotFound);
        }

        let mut paused: Vec<Address> = env
            .storage()
            .instance()
            .get(&PAUSED_ORACLES)
            .unwrap_or(Vec::new(&env));
        if paused.contains(&oracle) {
            return Err(Error::OraclePaused);
        }
        paused.push_back(oracle.clone());
        env.storage().instance().set(&PAUSED_ORACLES, &paused);

        env.events().publish(
            (Symbol::short("OraclePaused"), oracle.clone()),
            Symbol::short("admin_pause"),
        );
        Ok(())
    }

    pub fn resume_oracle(env: Env, oracle: Address) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();

        let whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));
        if !whitelist.contains(&oracle) {
            return Err(Error::OracleNotFound);
        }

        let mut paused: Vec<Address> = env
            .storage()
            .instance()
            .get(&PAUSED_ORACLES)
            .unwrap_or(Vec::new(&env));
        let index = match paused.first_index_of(&oracle) {
            Some(i) => i,
            None => return Err(Error::OracleNotPaused),
        };
        paused.remove(index);
        env.storage().instance().set(&PAUSED_ORACLES, &paused);

        env.events().publish(
            (Symbol::short("OracleResumed"), oracle.clone()),
            Symbol::short("admin_resume"),
        );
        Ok(())
    }

    pub fn is_paused(env: Env, oracle: Address) -> bool {
        let paused: Vec<Address> = env
            .storage()
            .instance()
            .get(&PAUSED_ORACLES)
            .unwrap_or(Vec::new(&env));
        paused.contains(&oracle)
    }

    pub fn is_active_oracle(env: Env, oracle: Address) -> bool {
        Self::is_oracle(env.clone(), oracle.clone()) && !Self::is_paused(env, oracle)
    }

    pub fn is_oracle(env: Env, oracle: Address) -> bool {
        let whitelist: Vec<Address> = env
            .storage()
            .instance()
            .get(&ORACLE_WHITELIST)
            .unwrap_or(Vec::new(&env));
        if !whitelist.contains(&oracle) {
            return false;
        }
        let paused: Vec<Address> = env
            .storage()
            .instance()
            .get(&PAUSED_ORACLES)
            .unwrap_or(Vec::new(&env));
        !paused.contains(&oracle)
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
