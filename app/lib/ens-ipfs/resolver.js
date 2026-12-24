import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  custom,
  decodeFunctionResult,
  encodeFunctionData,
  toHex,
} from 'viem';
import { namehash, normalize, packetToBytes } from 'viem/ens';
import resolverAbi from './contracts/resolver';
import universalResolverAbi from './contracts/universal-resolver';
import contentHash from 'content-hash';
import multihash from 'multihashes';
import { toUnicode } from 'punycode/';
import Engine from '../../core/Engine';
import { IPFS_GATEWAY_DISABLED_ERROR } from '../../components/Views/BrowserTab/constants';
import { ENS_UNIVERSAL_RESOLVER_ADDRESS } from '../../constants/ens';

// Tells viem to make the CCIP-Read (ERC-3668) gateway requests itself, instead
// of sending them through a batch gateway
const LOCAL_BATCH_GATEWAY_URL = 'x-batch-gateway:true';

export default async function resolveEnsToIpfsContentId({
  provider,
  name,
  chainId,
}) {
  const universalResolverAddress = getUniversalResolverForChainId(chainId);
  if (!universalResolverAddress) {
    throw new Error(
      `EnsIpfsResolver - no known ens-ipfs registry for chainId "${chainId}"`,
    );
  }
  const client = createPublicClient({
    // NetworkController already retries failed requests
    transport: custom(provider, { retryCount: 0 }),
  });
  // Hostnames with non-ASCII characters are in punycode, which is not valid in
  // ENS names
  const normalizedName = normalize(toUnicode(name));

  // Reads a record of the name, or returns undefined if its resolver does not
  // support that type of record
  const readRecord = async (functionName) => {
    try {
      const [result] = await client.readContract({
        address: universalResolverAddress,
        abi: universalResolverAbi,
        functionName: 'resolveWithGateways',
        args: [
          toHex(packetToBytes(normalizedName)),
          encodeFunctionData({
            abi: resolverAbi,
            functionName,
            args: [namehash(normalizedName)],
          }),
          [LOCAL_BATCH_GATEWAY_URL],
        ],
      });
      return decodeFunctionResult({
        abi: resolverAbi,
        functionName,
        data: result,
      });
    } catch (error) {
      const errorName = getRevertErrorName(error);
      if (errorName === 'UnsupportedResolverProfile') {
        return undefined;
      }
      if (errorName === 'ResolverNotFound') {
        throw new Error(
          `EnsIpfsResolver - no resolver found for name "${name}"`,
        );
      }
      throw error;
    }
  };

  const rawContentHash = await readRecord('contenthash');
  if (rawContentHash !== undefined) {
    if (hexValueIsEmpty(rawContentHash)) {
      throw new Error(
        `EnsIpfsResolver - no content ID found for name "${name}"`,
      );
    }
    const decodedContentHash = contentHash.decode(rawContentHash);
    const type = contentHash.getCodec(rawContentHash);
    if (!Engine.context.PreferencesController.state.isIpfsGatewayEnabled) {
      throw new Error(IPFS_GATEWAY_DISABLED_ERROR);
    }
    return { type, hash: decodedContentHash };
  }

  // lookup content id on legacy resolvers
  const content = await readRecord('content');
  if (content !== undefined) {
    if (hexValueIsEmpty(content)) {
      throw new Error(
        `EnsIpfsResolver - no content ID found for name "${name}"`,
      );
    }
    const nonPrefixedHex = content.slice(2);

    // Multihash
    const buffer = multihash.fromHexString(nonPrefixedHex);
    const contentId = multihash.toB58String(
      multihash.encode(buffer, 'sha2-256'),
    );
    if (!Engine.context.PreferencesController.state.isIpfsGatewayEnabled) {
      throw new Error(IPFS_GATEWAY_DISABLED_ERROR);
    }
    return { type: 'ipfs-ns', hash: contentId };
  }

  throw new Error(
    `EnsIpfsResolver - the resolver for name "${name}" is not standard, it should either supports contenthash() or content()`,
  );
}

function getRevertErrorName(error) {
  if (!(error instanceof BaseError)) {
    return undefined;
  }
  const revertError = error.walk(
    (cause) => cause instanceof ContractFunctionRevertedError,
  );
  return revertError?.data?.errorName;
}

function hexValueIsEmpty(value) {
  return [
    undefined,
    null,
    '0x',
    '0x0',
    '0x0000000000000000000000000000000000000000000000000000000000000000',
  ].includes(value);
}

function getUniversalResolverForChainId(chainId) {
  switch (chainId) {
    // mainnet and sepolia
    case '0x1':
    case '0xaa36a7':
      return ENS_UNIVERSAL_RESOLVER_ADDRESS;
    default:
      return null;
  }
}

export function isGatewayUrl(urlObj) {
  // All IPFS gateway urls start with the path /ipfs/
  if (urlObj.pathname.substr(0, 6) === '/ipfs/') return true;
  // All Swarm gateway urls start with the path /bzz:/
  if (urlObj.pathname.substr(0, 6) === '/bzz:/') return true;
  // All IPNS gateway urls start with the path /ipns/
  if (urlObj.pathname.substr(0, 6) === '/ipns/') return true;

  return false;
}
