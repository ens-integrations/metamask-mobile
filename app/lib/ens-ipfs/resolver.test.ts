import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  type Hex,
} from 'viem';
import { namehash } from 'viem/ens';
import Engine from '../../core/Engine';
import { ENS_UNIVERSAL_RESOLVER_ADDRESS } from '../../constants/ens';
import resolverAbi from './contracts/resolver';
import universalResolverAbi from './contracts/universal-resolver';
import resolveEnsToIpfsContentId from './resolver';

jest.mock('../../core/Engine', () => ({
  context: {
    PreferencesController: { state: { isIpfsGatewayEnabled: true } },
  },
}));

const RESOLVER_ADDRESS = '0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63';
const CID = 'QmRAQB6YaCyidP37UdDnjFY5vQuiBrcqdyoW1CuDgwxkD4';
const DIGEST =
  '29f2d17be6139079dc48696d1f582a8530eb9805b561eda517e22a892c7e3f1f';
const CONTENTHASH: Hex = `0xe30101701220${DIGEST}`;

const encodeResult = (type: 'bytes' | 'bytes32', value: Hex) =>
  encodeFunctionResult({
    abi: universalResolverAbi,
    functionName: 'resolveWithGateways',
    result: [encodeAbiParameters([{ type }], [value]), RESOLVER_ADDRESS],
  });

// The shape in which NetworkController surfaces a reverted eth_call
const createRevert = (errorName: string, args: unknown[]) =>
  Object.assign(new Error('Internal JSON-RPC error.'), {
    code: -32603,
    data: {
      code: 3,
      message: 'execution reverted',
      data: encodeErrorResult({ abi: universalResolverAbi, errorName, args }),
    },
  });

const decodeResolveArgs = (data: Hex) =>
  decodeFunctionData({ abi: universalResolverAbi, data }).args as unknown as [
    name: Hex,
    data: Hex,
    gateways: string[],
  ];

const createProvider = (records: Record<string, () => Hex>) => ({
  request: jest.fn(
    async ({ params }: { method: string; params: [{ data: Hex }] }) => {
      const [, data] = decodeResolveArgs(params[0].data);
      const record = decodeFunctionData({ abi: resolverAbi, data });
      return records[record.functionName]();
    },
  ),
});

const unsupportedProfile = () => {
  throw createRevert('UnsupportedResolverProfile', ['0xbc1c58d1']);
};

describe('resolveEnsToIpfsContentId', () => {
  beforeEach(() => {
    Engine.context.PreferencesController.state.isIpfsGatewayEnabled = true;
  });

  it('reads the contenthash through the Universal Resolver', async () => {
    const provider = createProvider({
      contenthash: () => encodeResult('bytes', CONTENTHASH),
    });

    const result = await resolveEnsToIpfsContentId({
      provider,
      name: 'Vitalik.eth',
      chainId: '0x1',
    });

    expect(result).toStrictEqual({ type: 'ipfs-ns', hash: CID });
    expect(provider.request).toHaveBeenCalledTimes(1);
    const { method, params } = provider.request.mock.calls[0][0];
    expect(method).toBe('eth_call');
    expect(params[0]).toMatchObject({ to: ENS_UNIVERSAL_RESOLVER_ADDRESS });
    const [name, data] = decodeResolveArgs(params[0].data);
    expect(name).toBe('0x07766974616c696b0365746800');
    expect(decodeFunctionData({ abi: resolverAbi, data }).args).toStrictEqual([
      namehash('vitalik.eth'),
    ]);
  });

  it('decodes punycode hostnames', async () => {
    const provider = createProvider({
      contenthash: () => encodeResult('bytes', CONTENTHASH),
    });

    const result = await resolveEnsToIpfsContentId({
      provider,
      name: 'xn--mnchen-3ya.eth',
      chainId: '0x1',
    });

    expect(result).toStrictEqual({ type: 'ipfs-ns', hash: CID });
    const [, data] = decodeResolveArgs(
      provider.request.mock.calls[0][0].params[0].data,
    );
    expect(decodeFunctionData({ abi: resolverAbi, data }).args).toStrictEqual([
      namehash('münchen.eth'),
    ]);
  });

  it('falls back to the content record on legacy resolvers', async () => {
    const provider = createProvider({
      contenthash: unsupportedProfile,
      content: () => encodeResult('bytes32', `0x${DIGEST}`),
    });

    const result = await resolveEnsToIpfsContentId({
      provider,
      name: 'legacy.eth',
      chainId: '0xaa36a7',
    });

    expect(result).toStrictEqual({ type: 'ipfs-ns', hash: CID });
  });

  it('throws if the resolver supports neither record', async () => {
    const provider = createProvider({
      contenthash: unsupportedProfile,
      content: unsupportedProfile,
    });

    await expect(
      resolveEnsToIpfsContentId({
        provider,
        name: 'test.eth',
        chainId: '0x1',
      }),
    ).rejects.toThrow('is not standard');
  });

  it('throws if the name has no resolver', async () => {
    const provider = createProvider({
      contenthash: () => {
        throw createRevert('ResolverNotFound', ['0x00']);
      },
    });

    await expect(
      resolveEnsToIpfsContentId({
        provider,
        name: 'test.eth',
        chainId: '0x1',
      }),
    ).rejects.toThrow('no resolver found for name "test.eth"');
  });

  it('throws if the contenthash is empty', async () => {
    const provider = createProvider({
      contenthash: () => encodeResult('bytes', '0x'),
    });

    await expect(
      resolveEnsToIpfsContentId({
        provider,
        name: 'test.eth',
        chainId: '0x1',
      }),
    ).rejects.toThrow('no content ID found for name "test.eth"');
  });

  it('throws if the IPFS gateway is disabled', async () => {
    Engine.context.PreferencesController.state.isIpfsGatewayEnabled = false;
    const provider = createProvider({
      contenthash: () => encodeResult('bytes', CONTENTHASH),
    });

    await expect(
      resolveEnsToIpfsContentId({
        provider,
        name: 'vitalik.eth',
        chainId: '0x1',
      }),
    ).rejects.toThrow('IPFS gateway is disabled');
  });

  it('throws on unsupported chains', async () => {
    const provider = createProvider({});

    await expect(
      resolveEnsToIpfsContentId({
        provider,
        name: 'vitalik.eth',
        chainId: '0x89',
      }),
    ).rejects.toThrow(
      'EnsIpfsResolver - no known ens-ipfs registry for chainId "0x89"',
    );
    expect(provider.request).not.toHaveBeenCalled();
  });
});
