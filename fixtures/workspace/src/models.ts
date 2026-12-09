/**
 * Represents a domain user.
 */
export interface User {
  readonly id: string;
  name: string;
  email?: string;
}

/**
 * Formats a greeting for the given user.
 * @param user - The user to greet.
 * @param excited - Whether to append an exclamation mark.
 * @returns The formatted greeting string.
 */
export function greet(user: User, excited = false): string {
  // TODO: support localized greetings
  return `Hello, ${user.name}${excited ? '!' : '.'}`;
}

export class GreeterService {
  constructor(public readonly prefix: string) {}

  /** Greets a user with the configured prefix. */
  format(user: User): string {
    return `${this.prefix}: ${greet(user, true)}`;
  }
}
