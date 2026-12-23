export type TradingSettings = {
  version: '1'; network: 'regtest'; relays: string[];
  bitcoin_chain: string; purity_chain: string; bitcoin_profile: string; purity_profile: string;
};
export function parseTradingSettings(input: unknown): TradingSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Public Settings Format Invalid');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join() !== 'bitcoin_chain,bitcoin_profile,network,purity_chain,purity_profile,relays,version' || value.version !== '1' || value.network !== 'regtest') throw Error('Accept only regtest public settings and do not contain wallets or private key materials');
  const endpoint = (raw: unknown, relay: boolean): string => {
    if (typeof raw !== 'string' || !raw || raw.length > 2048) throw Error('Cannot initialise Evolution’s mail component.');
    let url: URL;
    try { url = new URL(raw); } catch { throw Error('Cannot initialise Evolution’s mail component.'); }
    if (url.username || url.password || url.hash || url.search) throw Error('The service address should not contain a certificate, search parameters or clip');
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (!(relay ? url.protocol === 'wss:' || local && url.protocol === 'ws:' : url.protocol === 'https:' || local && url.protocol === 'http:')) throw Error('Remote access must be used TLS');
    return url.href;
  };
  if (!Array.isArray(value.relays) || value.relays.length < 2 || value.relays.length > 8) throw Error('Please configure 2 – 8 independent replay');
  const relays = value.relays.map(raw => endpoint(raw, true));
  if (new Set(relays).size !== relays.length) throw Error('Relay Address Not Repeat');
  for (const field of ['bitcoin_profile', 'purity_profile']) if (typeof value[field] !== 'string' || !/^[0-9a-f]{64}$/.test(value[field])) throw Error('Please fill in the chain for independent verification');
  if (value.bitcoin_profile === value.purity_profile) throw Error('The two chains must be used differently');
  return {version:'1', network:'regtest', relays, bitcoin_chain:endpoint(value.bitcoin_chain,false), purity_chain:endpoint(value.purity_chain,false), bitcoin_profile:value.bitcoin_profile as string, purity_profile:value.purity_profile as string};
}
