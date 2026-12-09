import { GreeterService, greet, type User } from './models';

export function runDemo(): string {
  const user: User = { id: '1', name: 'Ada' };
  const svc = new GreeterService('Welcome');
  const msg = svc.format(user);
  return msg.toUpperCase() + greet(user);
}
