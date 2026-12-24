import Engine from '../core/Engine';
import { createPublicClient, custom } from 'viem';
import { normalize } from 'viem/ens';
import {
  ChainId,
  InfuraNetworkType,
  NetworkType,
} from '@metamask/controller-utils';
// One hour cache threshold.
const CACHE_REFRESH_THRESHOLD = 60 * 60 * 1000;
import { ENS_UNIVERSAL_RESOLVER_ADDRESS } from '../constants/ens';
import { regex } from '../../app/util/regex';

/**
 * Utility class with the single responsibility
 * of caching ENS names
 *
 * TODO: Replace this entire module and cache with the core ENS controller
 */
export class ENSCache {
  static cache = {};
}

/**
 * A list of all chain IDs on which this module resolves ENS names.
 */
const ENS_SUPPORTED_CHAIN_IDS = [ChainId[NetworkType.mainnet]];

/**
 * Network IDs, used as the prefix of the cache keys.
 */
const ENS_SUPPORTED_NETWORK_IDS = {
  [InfuraNetworkType.mainnet]: '1',
};

/**
 * A map of chain ID to network ID for networks supported by this module.
 */
const CHAIN_ID_TO_NETWORK_ID = {
  [ChainId[NetworkType.mainnet]]:
    ENS_SUPPORTED_NETWORK_IDS[NetworkType.mainnet],
};

/**
 * Create a viem client on top of the current network provider.
 *
 * @returns {import('viem').PublicClient} The client.
 */
function createEnsClient() {
  const { provider } =
    Engine.context.NetworkController.getProviderAndBlockTracker();
  // NetworkController already retries failed requests
  return createPublicClient({ transport: custom(provider, { retryCount: 0 }) });
}

/**
 * Check that an ENS name is normalized (ENSIP-15). The Universal Resolver does
 * not check this for primary names, and a name that is not normalized can look
 * the same as another name.
 *
 * @param {string} name - The name to check.
 * @returns {boolean} Whether the name is normalized.
 */
function isNormalizedName(name) {
  try {
    return normalize(name) === name;
  } catch {
    return false;
  }
}

/**
 * Get a cached ENS name.
 *
 * @param {string} address - The address to lookup.
 * @param {string} chainId - The chain ID for the cached ENS name.
 * @returns {string|undefined} The cached ENS name, or undefined if the name
 * was not found in the cache.
 */
export function getCachedENSName(address, chainId) {
  const networkHasEnsSupport = ENS_SUPPORTED_CHAIN_IDS.includes(chainId);
  if (!networkHasEnsSupport) {
    return undefined;
  }

  const networkId = CHAIN_ID_TO_NETWORK_ID[chainId];
  const cacheEntry = ENSCache.cache[networkId + address];

  return cacheEntry?.name;
}

export async function doENSReverseLookup(address, chainId) {
  const { name: cachedName, timestamp } =
    ENSCache.cache[chainId + address] || {};
  const nowTimestamp = Date.now();
  if (timestamp && nowTimestamp - timestamp < CACHE_REFRESH_THRESHOLD) {
    return Promise.resolve(cachedName);
  }

  const networkHasEnsSupport = ENS_SUPPORTED_CHAIN_IDS.includes(chainId);

  if (networkHasEnsSupport) {
    const networkId = CHAIN_ID_TO_NETWORK_ID[chainId];
    try {
      // The Universal Resolver verifies that the name resolves to the address
      const name = await createEnsClient().getEnsName({
        address,
        universalResolverAddress: ENS_UNIVERSAL_RESOLVER_ADDRESS,
      });
      if (name && isNormalizedName(name)) {
        ENSCache.cache[networkId + address] = { name, timestamp: Date.now() };
        return name;
      }
      ENSCache.cache[networkId + address] = { timestamp: Date.now() };
      // eslint-disable-next-line no-empty
    } catch (e) {}
  }
}

export async function doENSLookup(ensName, chainId) {
  const networkHasEnsSupport = ENS_SUPPORTED_CHAIN_IDS.includes(chainId);

  if (networkHasEnsSupport) {
    try {
      const resolvedAddress = await createEnsClient().getEnsAddress({
        name: normalize(ensName),
        universalResolverAddress: ENS_UNIVERSAL_RESOLVER_ADDRESS,
      });
      return resolvedAddress ?? undefined;
      // eslint-disable-next-line no-empty
    } catch (e) {}
  }
}

export function isDefaultAccountName(name) {
  return regex.defaultAccount.test(name);
}
