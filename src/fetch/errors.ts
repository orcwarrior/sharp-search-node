/**
 * errors.ts — port of fetch.py's Unreadable/Blocked exceptions.
 */

/** An error message for the agent, when a page can't be read. */
export class Unreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Unreadable";
  }
}

/** The site answered with a bot check. Another user agent may get through. */
export class Blocked extends Unreadable {
  constructor(message: string) {
    super(message);
    this.name = "Blocked";
  }
}