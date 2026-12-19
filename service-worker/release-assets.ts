import { connectionOrigins, configuredAssetReader } from '../src/shared/public-asset-fetch';
import { isConnectionRoute } from '../src/shared/connection';
import { assetValid, type PlaybackAsset } from '../src/shared/playback-assets';

// Ask the requesting window, including before React starts. A worker can be
// restarted at any time, and cannot itself read the window's localStorage.
async function manualRoute(scope: ServiceWorkerGlobalScope, id: string) {
  const client = id && await scope.clients.get(id);
  if (!client) return;
  const value = await new Promise<unknown>(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, 500);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    client.postMessage({ type: 'SAME_PAGE_ASSET_ROUTE' }, [channel.port2]);
  });
  if (typeof value === 'string' && isConnectionRoute(value) && connectionOrigins[value]) return value;
}

export function releaseAssets(scope: ServiceWorkerGlobalScope) {
  const automatic = configuredAssetReader(scope.location.origin);
  return async (event: FetchEvent, entry: PlaybackAsset) => {
    const route = await manualRoute(scope, event.clientId);
    const read = route ? configuredAssetReader(scope.location.origin, () => [route]) : automatic;
    return read(entry.url, response => assetValid(response, entry), event.request.signal, 'foreground');
  };
}
