import { encodeFunctionResult, parseAbi, type Hex } from 'viem';
import { ENS_UNIVERSAL_RESOLVER_ADDRESS } from '../constants/ens';
import {
  isDefaultAccountName,
  getCachedENSName,
  doENSLookup,
  doENSReverseLookup,
  ENSCache,
} from './ENSUtils';

const mockRequest = jest.fn();

jest.mock('../core/Engine', () => ({
  context: {
    NetworkController: {
      getProviderAndBlockTracker: () => ({
        provider: {
          request: (...args: unknown[]) => mockRequest(...args),
        },
      }),
    },
  },
}));

const universalResolverAbi = parseAbi([
  'function resolveWithGateways(bytes name, bytes data, string[] gateways) view returns (bytes result, address resolver)',
  'function reverseWithGateways(bytes lookupAddress, uint256 coinType, string[] gateways) view returns (string primary, address resolver, address reverseResolver)',
]);
const RESOLVER_ADDRESS = '0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63';

const encodeAddressResult = (address: string) =>
  encodeFunctionResult({
    abi: universalResolverAbi,
    functionName: 'resolveWithGateways',
    result: [`0x${address.slice(2).padStart(64, '0')}`, RESOLVER_ADDRESS],
  });

const encodeNameResult = (name: string) =>
  encodeFunctionResult({
    abi: universalResolverAbi,
    functionName: 'reverseWithGateways',
    result: [name, RESOLVER_ADDRESS, RESOLVER_ADDRESS],
  });

// ReverseAddressMismatch('', '0x')
const REVERSE_ADDRESS_MISMATCH: Hex = `0xef9c03ce${'40'.padStart(64, '0')}${'60'.padStart(64, '0')}${'0'.repeat(128)}`;

const mockAddress = '0x0000000000000000000000000000000000000001';

// TODO: Stub this in individual tests using `jest.replaceProperty` after the
// update to Jest v29
let originalCacheContents: typeof ENSCache.cache;

describe('getCachedENSName', () => {
  beforeEach(() => {
    originalCacheContents = ENSCache.cache;
  });

  afterEach(() => {
    jest.resetAllMocks();
    jest.restoreAllMocks();
    // This prevents
    ENSCache.cache = originalCacheContents;
  });

  it('returns undefined for unsupported chain IDs', () => {
    ENSCache.cache = {};

    expect(getCachedENSName(mockAddress, '12345')).toBeUndefined();
  });

  it('returns undefined if there is no cached entry', () => {
    ENSCache.cache = {};

    expect(getCachedENSName(mockAddress, '1')).toBeUndefined();
  });

  it('returns a cached ENS name', () => {
    const networkId = '1';
    const chainId = '0x1';
    ENSCache.cache = {
      [`${networkId}${mockAddress}`]: {
        name: 'cachedname.metamask.eth',
        timestamp: Date.now(),
      },
    };

    expect(getCachedENSName(mockAddress, chainId)).toBe(
      'cachedname.metamask.eth',
    );
  });
});

describe('doENSLookup', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('resolves a name through the Universal Resolver', async () => {
    mockRequest.mockResolvedValue(encodeAddressResult(mockAddress));

    expect(await doENSLookup('Test.eth', '0x1')).toBe(mockAddress);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0][0]).toMatchObject({
      method: 'eth_call',
      params: [{ to: ENS_UNIVERSAL_RESOLVER_ADDRESS }, 'latest'],
    });
  });

  it('returns undefined if the name resolves to the zero address', async () => {
    mockRequest.mockResolvedValue(encodeAddressResult('0x0'));

    expect(await doENSLookup('test.eth', '0x1')).toBeUndefined();
  });

  it('returns undefined if the request fails', async () => {
    mockRequest.mockRejectedValue(new Error('network error'));

    expect(await doENSLookup('test.eth', '0x1')).toBeUndefined();
  });

  it('returns undefined for unsupported chain IDs', async () => {
    expect(await doENSLookup('test.eth', '0x89')).toBeUndefined();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('doENSReverseLookup', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    ENSCache.cache = {};
  });

  it('returns and caches the primary name', async () => {
    mockRequest.mockResolvedValue(encodeNameResult('test.eth'));

    expect(await doENSReverseLookup(mockAddress, '0x1')).toBe('test.eth');
    expect(getCachedENSName(mockAddress, '0x1')).toBe('test.eth');
    expect(mockRequest.mock.calls[0][0]).toMatchObject({
      method: 'eth_call',
      params: [{ to: ENS_UNIVERSAL_RESOLVER_ADDRESS }, 'latest'],
    });
  });

  it.each(['vitalik\u200b.eth', '\u200cvitalik.eth', 'Vitalik.eth'])(
    'ignores a primary name that is not normalized: %j',
    async (name) => {
      mockRequest.mockResolvedValue(encodeNameResult(name));

      expect(await doENSReverseLookup(mockAddress, '0x1')).toBeUndefined();
      expect(getCachedENSName(mockAddress, '0x1')).toBeUndefined();
    },
  );

  it('returns undefined if the name does not resolve to the address', async () => {
    mockRequest.mockRejectedValue(
      Object.assign(new Error('Internal JSON-RPC error.'), {
        code: -32603,
        data: {
          code: 3,
          message: 'execution reverted',
          data: REVERSE_ADDRESS_MISMATCH,
        },
      }),
    );

    expect(await doENSReverseLookup(mockAddress, '0x1')).toBeUndefined();
    expect(Object.keys(ENSCache.cache)).toStrictEqual([`1${mockAddress}`]);
    expect(getCachedENSName(mockAddress, '0x1')).toBeUndefined();
  });

  it('does not cache failed requests', async () => {
    mockRequest.mockRejectedValue(new Error('network error'));

    expect(await doENSReverseLookup(mockAddress, '0x1')).toBeUndefined();
    expect(ENSCache.cache).toStrictEqual({});
  });
});

describe('isDefaultAccountName', () => {
  const accountNameDefaultOne = 'Account 1';
  it('should match RegEx if name "Account 1" has default pattern', () => {
    expect(isDefaultAccountName(accountNameDefaultOne)).toEqual(true);
  });
  const accountNameDefaultTwo = 'Account 99999';
  it('should match RegEx if name "Account 99999" has default pattern', () => {
    expect(isDefaultAccountName(accountNameDefaultTwo)).toEqual(true);
  });
  const accountNameEmpty = '';
  it('should not match RegEx if name is empty', () => {
    expect(isDefaultAccountName(accountNameEmpty)).toEqual(false);
  });
  const accountNameUndefined = undefined;
  it('should not match RegEx if name is undefined', () => {
    expect(isDefaultAccountName(accountNameUndefined)).toEqual(false);
  });
  const accountNameNotDefault = 'Johns Wallet';
  it('should not match RegEx if name does not has default pattern', () => {
    expect(isDefaultAccountName(accountNameNotDefault)).toEqual(false);
  });
});
