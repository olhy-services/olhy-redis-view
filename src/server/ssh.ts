import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';

import { Client as SshClient, type ConnectConfig } from 'ssh2';

import type { ConnectionConfig } from '../shared/schema';
import { errorMessage, expandHome } from './util';

export interface Tunnel {
  /** Porta local (127.0.0.1) que leva ao Redis do outro lado. */
  port: number;
  close(): void;
}

/**
 * Túnel SSH: cada conexão em 127.0.0.1:<porta> vira um `forwardOut` até o
 * host:porta do Redis, visto a partir do servidor SSH.
 */
export async function openTunnel(config: ConnectionConfig, targetHost: string, targetPort: number): Promise<Tunnel> {
  const options: ConnectConfig = {
    host: config.sshHost,
    port: config.sshPort,
    username: config.sshUsername,
    readyTimeout: 15_000,
    keepaliveInterval: 15_000,
  };
  if (config.sshAuth === 'password') options.password = config.sshPassword;
  if (config.sshAuth === 'key') {
    if (!config.sshKeyPath) throw new Error('Informe o caminho da chave privada do SSH');
    try {
      options.privateKey = await readFile(expandHome(config.sshKeyPath));
    } catch (error) {
      throw new Error(`Não foi possível ler a chave SSH: ${errorMessage(error)}`, { cause: error });
    }
    if (config.sshPassphrase) options.passphrase = config.sshPassphrase;
  }
  if (config.sshAuth === 'agent') {
    const agent = process.env.SSH_AUTH_SOCK;
    if (!agent) throw new Error('SSH_AUTH_SOCK não está definido: o ssh-agent não está rodando');
    options.agent = agent;
  }

  const ssh = new SshClient();
  await new Promise<void>((resolve, reject) => {
    ssh.once('ready', () => resolve());
    ssh.once('error', (error) => reject(new Error(`SSH: ${error.message}`)));
    ssh.connect(options);
  });

  const server: Server = createServer((socket) => {
    ssh.forwardOut('127.0.0.1', 0, targetHost, targetPort, (error, stream) => {
      if (error) {
        socket.destroy();
        return;
      }
      socket.pipe(stream).pipe(socket);
      stream.on('close', () => socket.destroy());
      socket.on('close', () => stream.end());
      socket.on('error', () => stream.end());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    ssh.end();
    throw new Error('Não foi possível abrir a porta local do túnel');
  }
  ssh.on('error', () => server.close());
  ssh.on('close', () => server.close());

  return {
    port: address.port,
    close() {
      server.close();
      ssh.end();
    },
  };
}
