import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';

declare module 'vitest' {
  interface ProvidedContext { isolatedMongo: string }
}

const suffix = randomUUID().replaceAll('-', '');
export function isolatedDatabase(name: string) {
  const uri = new URL(inject('isolatedMongo'));
  if (uri.hostname !== '127.0.0.1' || !/^\w+$/.test(name)) throw new Error('Expected private test replica');
  uri.pathname = '/' + name + '_' + suffix;
  return uri.href;
}
