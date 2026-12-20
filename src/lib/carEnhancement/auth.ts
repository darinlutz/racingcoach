// Same wire format and replay window as the AI Lab. The dedicated secret, agent
// purpose and fixed path separate these requests from all other gateway APIs.
import { NonceCache, secretUsable, signRequest, verifyRequest } from '../localAi/signing.ts';

export const path = '/api/local-ai/car-enhancement';
const nonces = new NonceCache();
function parts(body: Buffer) {
  return { method: 'POST', path, body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body) };
}

export function sign(body: Buffer, secret: string): Record<string, string> {
  if (!secretUsable(secret)) throw new Error('Set CAR_ENHANCEMENT_SECRET to at least 32 characters');
  return signRequest(secret, 'agent', parts(body));
}

export function verify(body: Buffer, headers: Headers, secret: string): boolean {
  if (!secretUsable(secret)) return false;
  try {
    return verifyRequest(secret, 'agent', parts(body), headers, nonces).ok;
  } catch {
    return false; // invalid UTF-8
  }
}
