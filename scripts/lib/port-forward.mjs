// Passes every connection to 127.0.0.1:<port> on to <host>:<port>, as Docker does for `-p <port>:7566`: the gate on an
// installed JMeter (gate-local.sh) reaches its dashboard the way it reaches a container's. When one side leaves, the
// other is closed too, so the dashboard sees its last browser go and its idle timeout starts.
//   node port-forward.mjs <port on 127.0.0.1> <target host> <target port>
import net from 'node:net';

const [listen, host, port] = process.argv.slice(2);
if (!listen || !host || !port) { console.error('port-forward: <port on 127.0.0.1> <target host> <target port>'); process.exit(2); }

const server = net.createServer((client) => {
  const target = net.connect({ host, port: Number(port) });
  const end = () => { client.destroy(); target.destroy(); };
  for (const s of [client, target]) { s.on('error', end); s.on('close', end); }
  client.pipe(target); target.pipe(client);
});
server.on('error', (e) => { console.error(`port-forward: ${e.message}`); process.exit(1); });
server.listen(Number(listen), '127.0.0.1');
