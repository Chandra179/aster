import { Agent, buildConnector, setGlobalDispatcher } from 'undici';
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns';

// Pin each outbound connection to the checked address, including redirects.
const blocked = new BlockList();
for (const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8',
  '169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24',
  '192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [address, bits] = subnet.split('/');
  blocked.addSubnet(address, Number(bits));
}
const connect = buildConnector({ timeout: 10000 });
const dispatcher = new Agent({
  connect(options, callback) {
    const host = options.hostname;
    if (isIP(host) || options.protocol !== 'https:' || Number(options.port || 443) !== 443) {
      return callback(Error('Only public HTTPS domains supported'));
    }
    lookup(host, { family: 4 }, (error, address) => {
      if (error || blocked.check(address)) return callback(error ?? Error('Private address'));
      connect({ ...options, hostname: address, servername: host }, callback);
    });
  },
});
// Undici installs the compatibility adapter for Node's built-in fetch.
// Passing the v8 agent directly bypasses that adapter on Node 24.
setGlobalDispatcher(dispatcher);
