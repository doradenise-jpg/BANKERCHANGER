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
    NotInitialized = 5,
    OraclePaused = 6,
    OracleNotPaused = 7,
}

const ADMIN: Symbol = Symbol::short("ADMIN");
const ORACLE_WHITELIST: Symbol = Symbol::short("WHITELIST");
const REMOVALS: Symbol = Symbol::short("REMOVALS");
const PAUSED_ORACLES: Symbol = Symbol::short("PAUSED");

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
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .ok_or(Error::NotInitialized)?;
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
}
