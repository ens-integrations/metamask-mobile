/**
 * Mock responses for ENS resolution in E2E tests.
 *
 * Intercepts the eth_call RPC request that resolves vitalik.eth:
 * ENS Universal Resolver → contenthash (IPFS CID)
 *
 * Also mocks the IPFS gateway fetch that validates + serves the resolved content.
 *
 * All hex values are pre-computed to avoid importing app dependencies.
 */

import type { Mockttp } from 'mockttp';
import type { TestSpecificMock } from '../../framework/types';
import { safeGetBodyText } from '../MockServerE2E';
import { getDecodedProxiedURL } from '../../smoke-appium/notifications/utils/helpers';

// --- Pre-computed constants ---

// ENS Universal Resolver on mainnet
const ENS_UNIVERSAL_RESOLVER = '0xeeeeeeee14d718c2b47d9923deab1335e144eeee';

// Function selectors
const SELECTOR_RESOLVE_WITH_GATEWAYS = '0xa1472844'; // resolveWithGateways(bytes,bytes,string[])
const SELECTOR_CONTENTHASH = 'bc1c58d1'; // contenthash(bytes32)

// ABI-encoded response (pre-computed via viem's encodeFunctionResult)
// resolveWithGateways(bytes,bytes,string[]) → (bytes result, address resolver)
// The result is the ABI-encoded contenthash(bytes32) → bytes (EIP-1577 encoded IPFS CID)
// Encodes CIDv0 QmRAQB6YaCyidP37UdDnjFY5vQuiBrcqdyoW1CuDgwxkD4
// which decodes to CIDv1 base32: bafybeibj6lixxzqtsb45ysdjnupvqkufgdvzqbnvmhw2kf7cfkesy7r7d4
const CONTENTHASH_RESULT =
  '0x00000000000000000000000000000000000000000000000000000000000000400000000000000000000000004976fb03c32e5b8cfe2b6ccb31c09ba78ebaba41000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000026e3010170122029f2d17be6139079dc48696d1f582a8530eb9805b561eda517e22a892c7e3f1f0000000000000000000000000000000000000000000000000000';

// The CIDv0 that contentHash.decode() returns (used by the app to construct gateway URL)
export const ENS_IPFS_CID_V0 = 'QmRAQB6YaCyidP37UdDnjFY5vQuiBrcqdyoW1CuDgwxkD4';
const IPFS_CID_V0 = ENS_IPFS_CID_V0;

// The IPFS CID path segment used to match gateway requests.
// Works regardless of the gateway host (real dweb.link or mock localhost).
const IPFS_CID_PATH = `/ipfs/${IPFS_CID_V0}`;

// --- Fixture HTML content ---

const ENS_INDEX_HTML = `<!DOCTYPE html>
<html>
<head><title>vitalik.eth</title></head>
<body>
  <h1>vitalik.eth</h1>
  <nav>
    <a id="ens-general-link" href="./categories/general.html">General</a>
  </nav>
</body>
</html>`;

const ENS_GENERAL_HTML = `<!DOCTYPE html>
<html>
<head><title>General</title></head>
<body><h1>General</h1></body>
</html>`;

// --- Mock implementation ---

interface EthCallParam {
  to?: string;
  data?: string;
}

interface JsonRpcRequest {
  id?: number;
  method?: string;
  params?: unknown[];
}

/**
 * Handles an eth_call request targeting ENS contracts.
 * Returns the appropriate ABI-encoded response or null if not an ENS call.
 */
function handleEnsEthCall(body: JsonRpcRequest): string | null {
  if (body.method !== 'eth_call') return null;

  const params = body.params as EthCallParam[] | undefined;
  const to = params?.[0]?.to?.toLowerCase();
  const data = params?.[0]?.data?.toLowerCase();

  if (!to || !data) return null;

  // ENS Universal Resolver — resolveWithGateways(name, contenthash(node), gateways)
  if (
    to === ENS_UNIVERSAL_RESOLVER &&
    data.startsWith(SELECTOR_RESOLVE_WITH_GATEWAYS) &&
    data.includes(SELECTOR_CONTENTHASH)
  ) {
    return CONTENTHASH_RESULT;
  }

  return null;
}

/**
 * TestSpecificMock that mocks the full ENS resolution chain for vitalik.eth
 * plus the IPFS gateway response serving local fixture HTML.
 */
export const ensResolutionMock: TestSpecificMock = async (
  mockServer: Mockttp,
) => {
  // Mock mainnet RPC eth_call requests through the mobile proxy
  await mockServer
    .forPost('/proxy')
    .matching((request) => {
      const url = getDecodedProxiedURL(request.url);
      // Match mainnet Infura endpoints
      return url.includes('mainnet.infura.io');
    })
    .asPriority(1000)
    .thenCallback(async (request) => {
      try {
        const bodyText = await safeGetBodyText(request);
        if (!bodyText) {
          return {
            statusCode: 200,
            body: JSON.stringify({ id: 1, jsonrpc: '2.0', result: '0x' }),
          };
        }

        const body: JsonRpcRequest = JSON.parse(bodyText);
        const ensResult = handleEnsEthCall(body);

        return {
          statusCode: 200,
          body: JSON.stringify({
            id: body.id ?? 1,
            jsonrpc: '2.0',
            result: ensResult ?? '0x',
          }),
        };
      } catch {
        return {
          statusCode: 200,
          body: JSON.stringify({ id: 1, jsonrpc: '2.0', result: '0x' }),
        };
      }
    });

  // Mock IPFS gateway — serves fixture HTML for the resolved CID.
  //
  // Requires the test to override ipfsGateway in PreferencesController
  // to point at the mock server (http://localhost:8000/ipfs/), so that
  // the WebView loads content from the mock server instead of dweb.link.
  //
  // Two rules are needed because the app makes two distinct requests:
  // 1. fetch() validation — goes through the /proxy endpoint
  // 2. WebView navigation — hits the mock server directly

  // Rule 1: Proxy-routed fetch() validation
  await mockServer
    .forGet('/proxy')
    .matching((request) => {
      const url = getDecodedProxiedURL(request.url);
      return url.includes(IPFS_CID_PATH);
    })
    .asPriority(1000)
    .thenCallback(async (request) => {
      const url = getDecodedProxiedURL(request.url);
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: url.includes('/categories/general.html')
          ? ENS_GENERAL_HTML
          : ENS_INDEX_HTML,
      };
    });

  // Rule 2: Direct WebView requests to /ipfs/<CID>/...
  await mockServer
    .forGet()
    .matching((request) => request.path.includes(IPFS_CID_PATH))
    .asPriority(1000)
    .thenCallback(async (request) => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: request.path.includes('/categories/general.html')
        ? ENS_GENERAL_HTML
        : ENS_INDEX_HTML,
    }));
};
