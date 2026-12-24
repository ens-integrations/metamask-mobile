/**
 * The ENS Universal Resolver, the canonical entry point for ENS resolution on
 * mainnet and Sepolia. It is an upgradeable proxy owned by the ENS DAO, so its
 * address is stable.
 *
 * It is set here, rather than read from `viem/chains`, so that the definitions
 * of every chain are not added to the bundle.
 *
 * @see https://docs.ens.domains/resolvers/universal
 */
export const ENS_UNIVERSAL_RESOLVER_ADDRESS =
  '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
